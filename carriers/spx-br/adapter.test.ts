import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { createTracker } from '../../facade/index.js';
import { adapter, SPX_BR_API, SPX_BR_FLEET_API, spxBrFleetQuery, SpxBrTracker } from './adapter.js';
import { normalizeSpxBrNumber, parseSpxBr, parseSpxBrFleet, spxBrHubPlace, spxBrPlacedText, spxBrSigner, spxBrStageWording, spxBrWording } from './parser.js';
import { spxBrStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'BR2600000000011';
const IN_TRANSIT = 'BR260000000002X';
const UNKNOWN = 'BR2600000000003';
const FLEET = 'BR2600000000045';
// The order lookup's answer for a number its orders do not hold.
const NOT_HELD = { retcode: 2, message: 'not found spx order', detail: 'Oops, an unexpected error has occurred', debug: '' };
// The fleet feed's answer for a number it does not know.
const FLEET_UNKNOWN = { retcode: -1000, message: 'Server error. Please try again later.', data: {} };

type Row = Record<string, unknown>;
type Tracking = Row & { records: Row[] };
type Reply = Row & { data: Row & { sls_tracking_info: Tracking } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (tracking: Tracking, reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply.data.sls_tracking_info, reply);
  return reply;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SPX Express Brazil HTTP adapter', () => {
  it('asks the tracker’s lookup for the whole number once, in the page’s language, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SpxBrTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' br 2600-0000-0002x ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${SPX_BR_API}?spx_tn=${IN_TRANSIT}&language_code=pt`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init).not.toHaveProperty('body');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'spx-br', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('keeps the scans of a delivery once, as instants, with their places, the recipient and who received it', () => {
    const result = parseSpxBr(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Pedido entregue', last_update: '2026-05-19T12:53:20Z', delivered_at: '2026-05-19T12:53:20Z',
      receiver_name: 'Pessoa Exemplo', signed_by: 'Pessoa Exemplo' });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['2026-05-19T12:53:20Z', 'F980', 'delivered', null],
      ['2026-05-19T08:26:40Z', 'F600', 'out_for_delivery', null],
      // The page hides the arrival at the last-mile hub.
      ['2026-05-19T03:43:20Z', 'F599', 'in_transit', 'Porto Modelo - RJ'],
      // A departure names its centre only in its wording.
      ['2026-05-18T16:46:40Z', 'F540', 'in_transit', 'Vila Amostra - SP'],
      ['2026-05-17T19:33:20Z', 'F515', 'in_transit', 'Vila Amostra - SP'],
      // The repeated sorting scan is kept once.
      ['2026-05-17T16:46:40Z', 'F510', 'in_transit', 'Vila Amostra - SP'],
      ['2026-05-17T14:00:00Z', 'F450', 'in_transit', 'Cidade Exemplo - SP'],
      ['2026-05-17T03:26:40Z', 'F440', 'in_transit', 'Cidade Exemplo - SP'],
      ['2026-05-17T01:06:40Z', 'F100', 'accepted', 'Bairro do Vendedor - SP'],
      // A pickup that collected nothing, which the page hides; its bookkeeping stays out.
      ['2026-05-16T22:20:00Z', 'F001', 'registered', null],
      ['2026-05-16T14:00:00Z', 'F000', 'registered', null],
    ]);
    expect(result.events![7]).toMatchObject({ point: { latitude: -23.5, longitude: -46.6 },
      description: 'Seu pedido chegou ao centro logístico' });
    expect(result.events![3]).not.toHaveProperty('point');
    // The coordinates of a pickup are the seller's.
    expect(result.events![8]).not.toHaveProperty('point');
    // The buyer's line names who received the parcel, which the page's own does not.
    expect(result.events![0]).toMatchObject({ description: 'Pedido entregue', original_description: 'Pedido entregue. Recebido por: Pessoa Exemplo' });
    expect(result.events!.every((event) => !('local_time' in event))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Rua |Avenida|R101|1000000000000000001/);
  });

  it('places a delivery where the reply says, and adds the reason a round failed', () => {
    const result = parseSpxBr(changed('delivered', (tracking) => {
      Object.assign(tracking.records[0]!, { tracking_code: 'F650', description: 'Houve um imprevisto durante a entrega do seu pedido',
        reason_code: 'R000', reason_desc: 'Destinatário ausente', buyer_description: '' });
      Object.assign(tracking.records[1]!.current_location as Row, { location_name: 'Porto Modelo - RJ', lat: '-22.8', lng: '-43.2' });
    }), DELIVERED);
    expect(result.events!.slice(0, 2)).toMatchObject([
      { description: 'Houve um imprevisto durante a entrega do seu pedido. Motivo: Destinatário ausente', stage: 'failed_attempt' },
      { location: 'Porto Modelo - RJ', stage: 'out_for_delivery' },
    ]);
    expect(result.events![1]).not.toHaveProperty('point');
    // A line that gives the reason itself does not repeat it.
    expect(parseSpxBr(changed('delivered', (tracking) => {
      Object.assign(tracking.records[0]!, { tracking_code: 'F653', description: 'Insucesso na entrega por endereço incorreto.', reason_desc: 'Endereço incorreto' });
    }), DELIVERED).events![0]!.description).toBe('Insucesso na entrega por endereço incorreto.');
  });

  it('places a parcel waiting for its vehicle in the town its wording names', () => {
    const waiting = 'Seu pedido já está na área de transporte em Cidade Exemplo - SP aguardando veículo, aguarde novas atualizações.';
    const at = (description: string, over: Row = {}) => parseSpxBr(changed('in-transit', (tracking) => {
      Object.assign(tracking.records[0]!, { tracking_code: 'A103', description, reason_desc: '', current_location: null, ...over });
    }), IN_TRANSIT).events![0]!;
    // The wording keeps its town, so a stored row differs by its place alone.
    expect(at(waiting)).toMatchObject({ description: waiting, location: 'Cidade Exemplo - SP', stage: 'in_transit' });
    expect(sameInstantIdentityPolicy('spx-br', { supportsScanMatching: true })?.matches?.(
      { stage: 'in_transit', description: waiting, location: 'Cidade Exemplo - SP', providerCode: 'A103' },
      { stage: 'in_transit', description: waiting, location: '', providerCode: 'A103' })).toBe(true);
    // The reply's own place stands, and the next centre's town is not where the parcel is.
    expect(at(waiting, { current_location: { location_name: 'Vila Amostra - RJ' } })).toMatchObject({ location: 'Vila Amostra - RJ' });
    expect(at('Seu pedido está a caminho do próximo centro logístico em Cidade Exemplo - SP')).not.toHaveProperty('location');
  });

  it('says what customs found, and reads its release as transit', () => {
    const at = (reason_desc: string, over: Record<string, unknown> = {}) => parseSpxBr(changed('in-transit', (tracking) => {
      Object.assign(tracking.records[0]!, { tracking_code: 'F380', description: 'Pedido em inspeção na alfândega de importação',
        reason_desc, ...over });
    }), IN_TRANSIT).events!.find((event) => event.description!.startsWith(String(over.description ?? 'Pedido em inspeção')))!;
    const inspection = 'Pedido em inspeção na alfândega de importação';
    const cancelled = at('Em Devolução/Declaração Cancelada');
    expect(cancelled).toMatchObject({ description: `${inspection}: Em Devolução/Declaração Cancelada`, stage: 'customs' });
    expect(at('')).toMatchObject({ description: inspection, stage: 'customs' });
    expect(at('R00')).toMatchObject({ description: inspection });
    // SPX's own line can give it already.
    expect(at('Em Fiscalização', { description: `${inspection}: Em Fiscalização` })).toMatchObject({ description: `${inspection}: Em Fiscalização` });
    const processing = 'Pedido está sendo processado pela alfândega de importação';
    expect(at('Liberada', { tracking_code: 'F370', description: processing }))
      .toMatchObject({ description: `${processing}: Liberada`, stage: 'in_transit', stage_source: 'carrier_map' });
    // A check stored without it keeps its row.
    const policy = sameInstantIdentityPolicy('spx-br', { supportsScanMatching: true })!;
    const stored = { stage: 'customs', description: inspection, location: '', providerCode: 'F380' };
    expect(policy.matches?.({ ...stored, description: cancelled.description! }, stored)).toBe(true);
    expect(policy.matches?.({ ...stored, description: cancelled.description!, providerCode: 'F979' }, { ...stored, providerCode: 'F979' })).toBe(false);
  });

  it('gives the agency a parcel waits at, and no longer once it leaves it', () => {
    const place = { location_name: 'Agência Exemplo', full_address: 'Rua Exemplo, 1, Cidade Exemplo - SP', lat: '-23.5', lng: '-46.6' };
    const at = (...newer: Record<string, unknown>[]) => parseSpxBr(changed('delivered', (tracking) => {
      const base = tracking.records.find((record) => record.tracking_code === 'F600')!;
      const clock = Number(base.actual_time);
      tracking.records = [...newer.map((row, index) => ({ ...base, ...row, actual_time: clock + 7200 * (newer.length - index) })),
        { ...base, tracking_code: 'F601', description: 'Pedido deve ser retirado na agência: Cidade Exemplo - SP', current_location: place, actual_time: clock }];
    }), DELIVERED);
    expect(at()).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Agência Exemplo\nRua Exemplo, 1, Cidade Exemplo - SP' });
    expect(at({ tracking_code: 'F980', description: 'Pedido entregue' })).toMatchObject({ current_stage: 'delivered', pickup_point: expect.stringContaining('Agência') });
    // The address as most agencies' come, with the region ahead of it and its empty fields.
    place.full_address = 'BR Estado Exemplo Cidade Exemplo 20000000 Avenida Exemplo, 1, N/A, , Cidade Exemplo, Estado Exemplo, 20000000';
    expect(at().pickup_point).toBe('Agência Exemplo\nAvenida Exemplo, 1, Cidade Exemplo, Estado Exemplo, 20000000');
    expect(at({ tracking_code: 'F600' })).not.toHaveProperty('pickup_point');
    expect(at({ tracking_code: 'F680', description: 'Pedido em devolução' })).not.toHaveProperty('pickup_point');
    const left = at({ tracking_code: 'F980', description: 'Pedido entregue' }, { tracking_code: 'F599', description: 'Seu pedido chegou ao último centro logístico: Porto Modelo - RJ' });
    expect(left.current_stage).toBe('delivered');
    expect(left).not.toHaveProperty('pickup_point');
  });

  it('files a parcel from abroad under customs, newest scan first by its clock', () => {
    const result = parseSpxBr(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: 'Pedido em inspeção na alfândega de importação', last_update: '2026-05-24T14:13:20Z' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['F380', 'customs', null],
      ['F366', 'customs', null],
      ['F360', 'in_transit', 'Aeroporto Internacional Exemplo'],
      // The customs check the reply lists after this later departure.
      ['F355', 'in_transit', 'Aeroporto de Trânsito'],
      ['F380', 'customs', null],
      ['F350', 'in_transit', 'Aeroporto de Trânsito'],
      ['F341', 'in_transit', 'Aeroporto Amostra'],
      ['F339', 'in_transit', 'Aeroporto Amostra'],
      ['F300', 'in_transit', 'Aeroporto Amostra'],
      ['F299', 'in_transit', 'Origem'],
      ['F200', 'in_transit', 'Origem'],
      ['F099', 'accepted', 'Cidade do Vendedor'],
      ['F000', 'registered', null],
    ]);
    expect(result.events![4]!.description).toBe('Pedido em inspeção na alfândega de importação: RFB - Descrição insuficiente/incompleta');
    // A scan without a Portuguese line keeps its English tracking name.
    expect(result.events![11]!.description).toBe('Pickup From Cross Border Seller');
    expect(result.events!.some((event) => event.point)).toBe(false);
  });

  it('reads a return, a refused import, a lost or discarded parcel and a code it does not know', () => {
    const returned = parseSpxBr(changed('delivered', (tracking) => {
      Object.assign(tracking.records[0]!, { tracking_code: 'F999', tracking_name: 'Returned to Sender', description: 'Pedido devolvido' });
    }), DELIVERED);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Pedido devolvido' });
    expect(returned).not.toHaveProperty('delivered_at');
    const refused = parseSpxBr(changed('in-transit', (tracking) => {
      tracking.records.unshift({ ...tracking.records[0]!, tracking_code: 'F979', actual_time: 1_780_000_000,
        description: 'O pacote não pôde ser importado, será retornado ou confiscado pela alfândega ' });
    }), IN_TRANSIT);
    expect(refused).toMatchObject({ status: 'exception', current_stage: 'exception' });
    const lost = parseSpxBr(changed('in-transit', (tracking) => {
      tracking.records.unshift({ ...tracking.records[0]!, tracking_code: 'F969', actual_time: 1_780_000_000,
        description: 'Pedido extraviado. Estorno será processado automaticamente.' });
    }), IN_TRANSIT);
    expect(lost).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(lost.events![0]).toMatchObject({ stage: 'exception', stage_source: 'carrier_map' });
    // A parcel disposed of after a failed delivery is neither delivered nor returned.
    const discarded = parseSpxBr(changed('in-transit', (tracking) => {
      tracking.records.unshift({ ...tracking.records[0]!, tracking_code: 'F996', actual_time: 1_780_000_000, description: 'Pedido descartado' });
    }), IN_TRANSIT);
    expect(discarded).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Pedido descartado' });
    expect(discarded.events![0]).toMatchObject({ stage: 'exception', stage_source: 'carrier_map' });
    // A pickup called off before SPX had the parcel is on no way to the recipient.
    const calledOff = parseSpxBr(changed('in-transit', (tracking) => {
      tracking.records = [{ ...tracking.records[0]!, tracking_code: 'F950', actual_time: 1_780_000_000, description: 'Solicitação de cancelamento da coleta' },
        { ...tracking.records[0]!, tracking_code: 'F000', actual_time: 1_779_000_000, description: 'Pedido em preparação' }];
    }), IN_TRANSIT);
    expect(calledOff).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Solicitação de cancelamento da coleta' });
    expect(calledOff.events?.map((event) => [event.provider_code, event.stage])).toEqual([['F950', 'exception'], ['F000', 'registered']]);
    const unmapped = parseSpxBr(changed('in-transit', (tracking) => {
      tracking.records.unshift({ ...tracking.records[0]!, tracking_code: 'F777', actual_time: 1_780_000_000, description: 'Aviso sintético' });
    }), IN_TRANSIT);
    // A scan nothing stages leaves the stage to the newest scan that has one.
    expect(unmapped.events![0]).not.toHaveProperty('stage');
    expect(unmapped).toMatchObject({ last_status_text: 'Aviso sintético', current_stage: 'customs' });
  });

  it('leaves a parcel posted at a drop-off point there when a pickup from it fails, not in transit', async () => {
    const posted = (collected: boolean) => changed('delivered', (tracking) => {
      tracking.records = tracking.records.filter((row) => ['F001', 'F004', 'F000', ...(collected ? ['F100'] : [])].includes(String(row.tracking_code)));
      Object.assign(tracking.records.find((row) => row.tracking_code === 'F004')!,
        { tracking_code: 'F098', tracking_name: 'Dropped Off', description: 'Pedido postado Cidade Exemplo - SP', display_flag: 1 });
      tracking.records.find((row) => row.tracking_code === 'F001')!.description = 'Não conseguimos coletar o pedido: Tempo insuficiente para coleta';
    });
    // Through the tracker, which reads every result's late registrations.
    const track = async (body: unknown) => (await createTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(reply(body)), providers: [], env: {} })
      .track({ number: DELIVERED, carrier: 'spx-br' }, { budgetMs: 3000 })).result;
    const waiting = await track(posted(false));
    expect(waiting).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(waiting.events.map((event) => [event.provider_code, event.stage])).toEqual([['F001', 'accepted'], ['F098', 'accepted'], ['F000', 'registered']]);
    expect((await track(posted(true))).events.map((event) => [event.provider_code, event.stage, event.stage_source]))
      .toEqual([['F100', 'accepted', 'carrier_map'], ['F001', 'accepted', 'none'], ['F098', 'accepted', 'carrier_map'], ['F000', 'registered', 'carrier_map']]);
    // One before the posting leaves the parcel with its seller.
    const unprepared = await track(fixture('delivered'));
    expect(unprepared.events.find((event) => event.provider_code === 'F001')).toMatchObject({ stage: 'registered' });
    // One after it that found the sender had not prepared the parcel leaves it at the point too: SPX collects it from
    // there without a new posting.
    const unpreparedAfter = (collected: boolean) => changed('delivered', (tracking) => {
      tracking.records = tracking.records.filter((row) => ['F001', 'F004', 'F000', ...(collected ? ['F100'] : [])].includes(String(row.tracking_code)));
      const pickup = tracking.records.find((row) => row.tracking_code === 'F001')!;
      Object.assign(tracking.records.find((row) => row.tracking_code === 'F004')!, { tracking_code: 'F098', tracking_name: 'Dropped Off',
        description: 'Pedido postado', display_flag: 1, actual_time: Number(pickup.actual_time) - 3600 });
      pickup.description = 'Não conseguimos coletar o pedido: Remetente não preparou o pedido';
    });
    const unpreparedWaiting = await track(unpreparedAfter(false));
    expect(unpreparedWaiting).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(unpreparedWaiting.events.map((event) => [event.provider_code, event.stage])).toEqual([['F001', 'accepted'], ['F098', 'accepted'], ['F000', 'registered']]);
    expect((await track(unpreparedAfter(true))).events.map((event) => [event.provider_code, event.stage]))
      .toEqual([['F100', 'accepted'], ['F001', 'accepted'], ['F098', 'accepted'], ['F000', 'registered']]);
  });

  it('ends a line whose template left its place empty before the "em" that led to it', () => {
    const unplaced = 'Pedido foi conferido e liberado para separação em';
    expect(spxBrWording(unplaced)).toBe('Pedido foi conferido e liberado para separação');
    expect(spxBrWording(`${unplaced} Cidade Exemplo - SP`)).toBe(`${unplaced} Cidade Exemplo - SP`);
    // A row stored with it is the same scan.
    const stored = { providerCode: 'F510', stage: 'in_transit', description: unplaced, location: 'Cidade Exemplo - SP' };
    expect(sameInstantIdentityPolicy('spx-br', { supportsScanMatching: true })?.matches?.({ ...stored, description: spxBrWording(unplaced) }, stored)).toBe(true);
  });

  it('reads the way back of a return the page hides, before the return it shows', () => {
    const hidden = (code: string, time: number, description: string) =>
      ({ tracking_code: code, tracking_name: 'Hidden', description, actual_time: time, display_flag: 0 });
    const result = parseSpxBr(changed('delivered', (tracking) => {
      tracking.records = tracking.records.slice(3);
      tracking.records.unshift(hidden('F677', 1_779_160_000, 'Pedido de devolução está a caminho .'),
        hidden('F674', 1_779_150_000, 'Parcel has been loaded to truck, to leave   soon'),
        hidden('F671', 1_779_140_000, 'Pedido de devolução chegou no centro logístico: Cidade Exemplo - SP'),
        hidden('F370', 1_779_130_000, 'Pedido está sendo processado pela alfândega de importação'));
    }), DELIVERED);
    expect(result.events!.slice(0, 4).map((event) => [event.provider_code, event.stage, event.description, event.location ?? null])).toEqual([
      ['F677', 'exception', 'Pedido de devolução está a caminho.', null],
      ['F671', 'exception', 'Pedido de devolução chegou no centro logístico', 'Cidade Exemplo - SP'],
      ['F370', 'customs', 'Pedido está sendo processado pela alfândega de importação', null],
      ['F540', 'in_transit', 'Seu pedido saiu do centro logístico', 'Vila Amostra - SP'],
    ]);
    expect(result).toMatchObject({ current_stage: 'exception', last_status_text: 'Pedido de devolução está a caminho.' });
  });

  it('reads the centre, origin or port a wording names as its place, and keeps a row stored with it in the wording', () => {
    expect(parseSpxBr(fixture('delivered'), DELIVERED).events!.slice(2, 8).map((event) => [event.description, event.location])).toEqual([
      ['Seu pedido chegou ao último centro logístico', 'Porto Modelo - RJ'],
      ['Seu pedido saiu do centro logístico', 'Vila Amostra - SP'],
      ['O pedido está em separação no centro logístico, novas atualizações em até 1 dia.', 'Vila Amostra - SP'],
      ['O pedido chegou ao centro e segue para a próxima etapa.', 'Vila Amostra - SP'],
      ['Seu pedido saiu do centro logístico', 'Cidade Exemplo - SP'],
      ['Seu pedido chegou ao centro logístico', 'Cidade Exemplo - SP'],
    ]);
    // The reply's place stands over the town the wording names.
    expect(parseSpxBr(fixture('in-transit'), IN_TRANSIT).events!.filter((event) => /^F3(?:41|50|55)$/.test(event.provider_code!))
      .map((event) => [event.description, event.location])).toEqual([
      ['Pedido saiu do porto de trânsito', 'Aeroporto de Trânsito'],
      ['Pedido chegou no porto de trânsito', 'Aeroporto de Trânsito'],
      ['Pedido saiu da origem', 'Aeroporto Amostra'],
    ]);
    // A reason after a colon, or a scan away from SPX's facilities, keeps its wording.
    expect(spxBrPlacedText('Pedido em inspeção na alfândega de importação: RFB - Motivo')).toEqual({
      description: 'Pedido em inspeção na alfândega de importação: RFB - Motivo', location: '' });
    expect(parseSpxBr(changed('delivered', (tracking) => {
      Object.assign(tracking.records[0]!, { description: 'Pedido entregue no centro logístico: Cidade Exemplo - SP' });
    }), DELIVERED).events![0]).toMatchObject({ description: 'Pedido entregue no centro logístico: Cidade Exemplo - SP' });

    const policy = sameInstantIdentityPolicy('spx-br', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'Seu pedido saiu do centro logístico', location: 'Cidade Exemplo - SP', providerCode: 'F540' };
    const stored = { ...incoming, description: 'Seu pedido saiu do centro logístico: Cidade Exemplo - SP' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, location: '' })).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Seu pedido saiu do centro logístico: Vila Amostra - SP', location: '' },
      { ...stored, location: 'Vila Amostra - SP' },
      { ...stored, providerCode: 'F450' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    const arrival = { ...incoming, description: 'O pedido chegou ao centro e segue para a próxima etapa.', providerCode: 'F510' };
    expect(policy?.matches?.(arrival, { ...arrival, description: 'O pedido chegou ao centro de : Cidade Exemplo - SP e segue para a próxima etapa.' })).toBe(true);

    // A parcel waiting at an agency names the agency's town, its place; the reply's own place is not read for it.
    const agency = parseSpxBr(changed('delivered', (tracking) => {
      Object.assign(tracking.records[0]!, { tracking_code: 'F601', description: 'Pedido deve ser retirado na agência: Cidade Exemplo - SP' });
    }), DELIVERED).events![0]!;
    expect(agency).toMatchObject({ description: 'Pedido deve ser retirado na agência', location: 'Cidade Exemplo - SP',
      stage: 'ready_for_pickup', stage_source: 'carrier_map' });
    expect(agency.point).toBeUndefined();
    const waiting = { stage: 'ready_for_pickup', description: 'Pedido deve ser retirado na agência', location: 'Cidade Exemplo - SP', providerCode: 'F601' };
    expect(policy?.matches?.(waiting, { ...waiting, description: 'Pedido deve ser retirado na agência: Cidade Exemplo - SP', location: '' })).toBe(true);

    // A posting names the town of its drop-off point, its place.
    const posted = parseSpxBr(changed('delivered', (tracking) => {
      tracking.records = tracking.records.filter((record) => record.tracking_code !== 'F001');
      Object.assign(tracking.records.find((record) => record.tracking_code === 'F000')!, { tracking_code: 'F098', description: 'Pedido postado Cidade Exemplo - SP' });
    }), DELIVERED).events!.find((event) => event.provider_code === 'F098')!;
    expect(posted).toMatchObject({ description: 'Pedido postado', location: 'Cidade Exemplo - SP', stage: 'accepted', stage_source: 'carrier_map' });
    const posting = { stage: 'accepted', description: 'Pedido postado', location: 'Cidade Exemplo - SP', providerCode: 'F098' };
    expect(policy?.matches?.(posting, { ...posting, description: 'Pedido postado Cidade Exemplo - SP', location: '' })).toBe(true);
    // One stored without its town.
    expect(policy?.matches?.(posting, { ...posting, location: '' })).toBe(true);
    expect(policy?.matches?.(posting, { ...posting, location: 'Vila Amostra - SP' })).toBe(false);
    expect(policy?.matches?.(posting, { ...posting, description: 'Pedido postado Cidade Exemplo - SP', providerCode: 'F100' })).toBe(false);
    // A delivery stored without who received it.
    const delivery = { stage: 'delivered', description: 'Seu pacote foi entregue a [Pessoa Exemplo]', location: '', providerCode: 'Delivered' };
    expect(policy?.matches?.(delivery, { ...delivery, description: 'Seu pacote foi entregue' })).toBe(true);
    expect(policy?.matches?.(delivery, { ...delivery, description: 'Seu pacote foi coletado' })).toBe(false);
  });

  it('keeps whoever received the parcel in the wording, and stages it without them', () => {
    expect(spxBrWording('Pedido entregue. Recebido por: Pessoa Exemplo')).toBe('Pedido entregue. Recebido por: Pessoa Exemplo');
    expect(spxBrStageWording('Pedido entregue. Recebido por: Pessoa Exemplo')).toBe('Pedido entregue');
    expect(spxBrSigner('Pedido entregue. Recebido por: Pessoa Exemplo')).toBe('Pessoa Exemplo');
    expect(spxBrWording('[LM Hub_SP_Exemplo] Seu pacote foi entregue a [Pessoa Exemplo] ')).toBe('[LM Hub_SP_Exemplo] Seu pacote foi entregue a [Pessoa Exemplo]');
    expect(spxBrStageWording('[LM Hub_SP_Exemplo] Seu pacote foi entregue a [Pessoa Exemplo]')).toBe('[LM Hub_SP_Exemplo] Seu pacote foi entregue');
    expect(spxBrSigner('[LM Hub_SP_Exemplo] Seu pacote foi entregue a [Pessoa Exemplo]')).toBe('Pessoa Exemplo');
    expect(spxBrSigner('Pedido entregue. Recebido por: Entregue')).toBe('');
    // A partner carrier's delivery leaves the name empty.
    expect(spxBrWording('[00000] Pacote foi entregue a  ')).toBe('[00000] Pacote foi entregue');
    expect(spxBrWording('Pacote [TO0000] está sendo transportado para [SoC_SP_Exemplo]'))
      .toBe('Pacote [TO0000] está sendo transportado para [SoC_SP_Exemplo]');
    expect(spxBrWording('Em breve, seu pedido seguirá de para o entregador responsável')).toBe('Em breve, seu pedido seguirá para o entregador responsável');
    expect(spxBrWording('Seu pacote foi recebido pelo centro de triagem')).toBe('Seu pacote foi recebido pelo centro de triagem');
  });

  it('reads an unknown number as not found, any other failure as inconclusive and a record without scans as no history', () => {
    expect(() => parseSpxBr(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // Several parcels under one number, or a failure of its own, do not say the parcel is missing.
    const several = { ...fixture('not-found'), message: String(fixture('not-found').message).replace('find [0]', 'find [2]') };
    expect(() => parseSpxBr(several, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate',
      message: 'SPX Express Brazil did not complete the lookup (retcode 2 -2023002, in GetLogisticOrderIndexMap, 2 found)' }));
    // The logs name the refusal by its codes, never by the reply's own words.
    expect(() => parseSpxBr({ retcode: 2001, message: `param is invalid: ${UNKNOWN}` }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'SPX Express Brazil did not complete the lookup (retcode 2001)' }));
    expect(() => parseSpxBr({ retcode: 0, data: { fulfillment_info: {} } }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseSpxBr(changed('delivered', (tracking) => { tracking.records = []; }), DELIVERED))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseSpxBr(changed('delivered', (tracking) => {
      tracking.records = tracking.records.filter((row) => !['F001', 'F599'].includes(String(row.tracking_code)));
      for (const row of tracking.records) row.display_flag = 0;
    }), DELIVERED)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('counts a shipment only when it names the number asked', () => {
    expect(() => parseSpxBr(fixture('in-transit'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'SPX Express Brazil answered for another shipment' }));
    expect(parseSpxBr(changed('in-transit', (tracking) => { tracking.sls_tn = IN_TRANSIT.toLowerCase(); }), IN_TRANSIT).events).toHaveLength(13);
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (_tracking: Tracking, body: Reply) => { delete (body as Row).retcode; },
      (_tracking: Tracking, body: Reply) => { body.data = 'shipment' as never; },
      (_tracking: Tracking, body: Reply) => { body.data.sls_tracking_info = 'tracking' as never; },
      (tracking: Tracking) => { delete (tracking as Row).sls_tn; },
      (tracking: Tracking) => { tracking.records = 'records' as never; },
      (tracking: Tracking) => { tracking.records = Array.from({ length: 1001 }, () => tracking.records[0]!); },
      (tracking: Tracking) => { tracking.records[0] = 'scan' as never; },
      (tracking: Tracking) => { tracking.records[0]!.actual_time = '1779200000'; },
      (tracking: Tracking) => { tracking.records[0]!.actual_time = 1_779_110_000_000; },
      (tracking: Tracking) => { delete tracking.records[0]!.actual_time; },
      (tracking: Tracking) => { tracking.records[0]!.description = ['Pedido entregue']; },
      (tracking: Tracking) => { tracking.records[0]!.tracking_code = 'F 980'; },
      (tracking: Tracking) => { tracking.records[0]!.description = ''; tracking.records[0]!.tracking_name = ''; },
    ]) {
      expect(() => parseSpxBr(changed('delivered', change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the orders for a marketplace label whole, the fleet feed for its shipment number, and binds both answers to it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-05-20T00:00:00Z'));
      const label = `${IN_TRANSIT}SPXLM00000001`;
      expect(normalizeSpxBrNumber(label.toLowerCase())).toBe(label);
      const direct = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
      await expect(carrier(direct).track({ number: label })).resolves.toMatchObject({ current_stage: 'customs' });
      expect(String(direct.mock.calls[0]![0])).toBe(`${SPX_BR_API}?spx_tn=${label}&language_code=pt`);
      const fleet = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(NOT_HELD)).mockResolvedValueOnce(reply(fixture('fleet-delivered')));
      await expect(carrier(fleet).track({ number: `${FLEET}SPXLM00000001` })).resolves.toMatchObject({ current_stage: 'delivered' });
      expect(String(fleet.mock.calls[1]![0])).toContain(`sls_tracking_number=${FLEET}%7C`);
      // Another shipment's label is not this one.
      expect(() => parseSpxBr(fixture('in-transit'), `${DELIVERED}SPXLM00000001`)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
      expect(() => parseSpxBrFleet(fixture('fleet-delivered'), `${IN_TRANSIT}SPXLM00000001`)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
      for (const number of [`${IN_TRANSIT}SPXLM0000001`, `${IN_TRANSIT}SPXLX00000001`]) {
        expect(() => normalizeSpxBrNumber(number), number).toThrow();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks the fleet feed, with its checksum and in the page’s Portuguese, for a number the order lookup does not hold', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-05-20T00:00:00Z'));
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(NOT_HELD)).mockResolvedValueOnce(reply(fixture('fleet-delivered')));
      const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
      const result = await new SpxBrTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(FLEET, { budgetMs: 1000 });
      expect(fetcher).toHaveBeenCalledTimes(2);
      const [url, init] = fetcher.mock.calls[1]!;
      const seconds = 1_779_235_200;
      const checksum = createHash('sha256').update(`${FLEET}${seconds}MGViZmZmZTYzZDJhNDgxY2Y1N2ZlN2Q1ZWJkYzlmZDY=`).digest('hex');
      expect(String(url)).toBe(`${SPX_BR_FLEET_API}?sls_tracking_number=${FLEET}%7C${seconds}${checksum}`);
      expect(spxBrFleetQuery(FLEET, seconds)).toBe(`${FLEET}|${seconds}${checksum}`);
      expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
        headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'SyntheticHost/1.0', 'x-language': 'br' } });
      expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'direct', outcome: 'indeterminate' }));
      expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'legacy', outcome: 'ok', fallbackFrom: 'direct' }));
      expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
        last_status_text: 'Seu pacote foi entregue a [Destinatária Sintética]', last_update: '2026-05-19T12:53:20Z', delivered_at: '2026-05-19T12:53:20Z',
        receiver_name: 'Destinatária Sintética', signed_by: 'Destinatária Sintética' });
      expect(result.events!.map((event) => [event.time, event.provider_code, event.stage, event.location ?? null, event.description])).toEqual([
        ['2026-05-19T12:53:20Z', 'Delivered', 'delivered', null, 'Seu pacote foi entregue a [Destinatária Sintética]'],
        // A round is at the hub that sends the courier out, and keeps it in its wording, which tells it from the bare line of the order's creation.
        ['2026-05-19T08:26:40Z', 'Delivering', 'out_for_delivery', 'Porto Modelo, RJ', '[Porto Modelo, RJ] Seu pacote está sendo entregue pelo entregador'],
        // A hub taking the parcel in is the scan's place, read from its code; the hub leaves the wording.
        // A hub's own scan stands for the line haul's unloading there, which leaves.
        ['2026-05-19T03:43:20Z', 'LMHub_Received', 'in_transit', 'Porto Modelo, RJ', 'Seu pacote foi recebido pelo centro de distribuição'],
        // A line haul's transfer id leaves; the hub it names is where it goes, not its place.
        ['2026-05-18T16:46:40Z', 'SOC_LHTransporting', 'in_transit', null, 'Pacote está sendo transportado para Porto Modelo, RJ'],
        ['2026-05-17T16:46:40Z', 'SOC_Received', 'in_transit', 'Cidade Exemplo, SP', 'Seu pacote foi recebido pelo centro de triagem'],
        ['2026-05-17T14:20:00Z', 'FMHub_LHTransporting', 'in_transit', null, 'Pacote está sendo transportado para Cidade Exemplo, SP'],
        ['2026-05-17T00:30:00Z', 'FMHub_Received', 'in_transit', 'Vila Amostra, SP', 'Seu pacote foi recebido pelo hub de coleta'],
        // The hub that made a pickup is not where it happened.
        ['2026-05-16T22:23:20Z', 'FMHub_Pickup_Done', 'accepted', null, 'Seu pacote foi coletado'],
        ['2026-05-16T13:36:40Z', 'Created', 'registered', null, 'O pedido foi criado'],
      ]);
      const text = JSON.stringify(result);
      for (const value of ['******0000', 'SYNTHETIC', 'TO2026', 'LT0TEST']) expect(text, value).not.toContain(value);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a drop-off point with its name, and an unloading its hub has not yet scanned at that hub', () => {
    const fleet = fixture('fleet-delivered') as unknown as { data: { tracking_list: Record<string, unknown>[] } };
    fleet.data.tracking_list = [
      { timestamp: 1_779_000_000, status: 'DOP_Received', message: '[Nome Sintético] Seu pacote foi recebido pelo ponto de coleta' },
      { timestamp: 1_779_000_100, status: 'FMHub_Pickup_Onhold', message: 'Coleta do pacote em espera. Motivo:[Baú com capacidade atingida]' },
      { timestamp: 1_779_090_000, status: 'SOC_LHUnloading', message: '[TO20260517TEST1] unloading at [SoC_SP_Cidade Exemplo] via Linehaul Trip [LT0TEST00001A1]' },
      // Another hub's scan does not stand for it.
      { timestamp: 1_779_090_100, status: 'LMHub_Received', message: '[LM Hub_RJ_Porto Modelo] Seu pacote foi recebido pelo centro de distribuição' },
    ];
    const result = parseSpxBrFleet(fleet, 'BR2600000000045');
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.location ?? null, event.description])).toEqual([
      ['LMHub_Received', 'in_transit', 'Porto Modelo, RJ', 'Seu pacote foi recebido pelo centro de distribuição'],
      ['SOC_LHUnloading', 'in_transit', 'Cidade Exemplo, SP', 'Unloading'],
      ['FMHub_Pickup_Onhold', 'accepted', null, 'Coleta do pacote em espera. Motivo:[Baú com capacidade atingida]'],
      ['DOP_Received', 'accepted', null, '[Nome Sintético] Seu pacote foi recebido pelo ponto de coleta'],
    ]);
    // The posting's stage, not the map's for that code.
    expect(result.events![2]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    // Without a posting, the parcel whose pickup waits is still with its seller.
    fleet.data.tracking_list = [
      { timestamp: 1_779_000_000, status: 'Created', message: 'O pedido foi criado' },
      { timestamp: 1_779_000_100, status: 'FMHub_Pickup_Onhold', message: 'Coleta do pacote em espera. Motivo:[Baú com capacidade atingida]' },
      { timestamp: 1_779_090_000, status: 'SOC_LHUnloading', message: '[TO20260517TEST1] unloading at [SoC_SP_Cidade Exemplo] via Linehaul Trip [LT0TEST00001A1]' },
    ];
    expect(parseSpxBrFleet({ ...fleet, data: { ...fleet.data, tracking_list: fleet.data.tracking_list.slice(0, 2) } }, 'BR2600000000045'))
      .toMatchObject({ current_stage: 'registered', events: [{ provider_code: 'FMHub_Pickup_Onhold', stage: 'registered' }, { provider_code: 'Created', stage: 'registered' }] });
    // A day after the unloading, the hub's scan is another arrival.
    fleet.data.tracking_list = [fleet.data.tracking_list[2]!,
      { timestamp: 1_779_090_000 + 86_401, status: 'SOC_Received', message: '[SoC_SP_Cidade Exemplo] Seu pacote foi recebido pelo centro de triagem' }];
    expect(parseSpxBrFleet(fleet, 'BR2600000000045').events!.map((event) => event.provider_code)).toEqual(['SOC_Received', 'SOC_LHUnloading']);
    // The hand-over at a service point is no delivery: the page's milestones stay at sorting.
    fleet.data.tracking_list = [
      { timestamp: 1_779_150_100, status: 'Transported_to_sp', message: 'Pacote entrege' },
      { timestamp: 1_779_150_000, status: 'Transporting_to_sp', message: 'Pacote coletado pelo transportador.' },
    ];
    expect(parseSpxBrFleet(fleet, 'BR2600000000045')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Pacote entrege', events: [{ provider_code: 'Transported_to_sp', stage: 'in_transit' }, { provider_code: 'Transporting_to_sp', stage: 'in_transit' }] });
    // A partner carrier's delivery, with its code first and no receiver's name.
    fleet.data.tracking_list = [{ timestamp: 1_779_200_000, status: '3PL_Delivered', message: '[00000] Pacote foi entregue a ' }];
    expect(parseSpxBrFleet(fleet, 'BR2600000000045')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Pacote foi entregue', events: [{ provider_code: '3PL_Delivered', stage: 'delivered', description: 'Pacote foi entregue' }] });
  });

  it('reads a hub\'s code as its town and state, and a scan stored with the code as the same scan', () => {
    for (const [code, place] of [
      ['SoC_ES_Exemplo', 'Exemplo, ES'],
      ['SoC_SP_Cidade Exemplo_A1', 'Cidade Exemplo, SP'],
      ['SoC_SP_Cidade Exemplo_02', 'Cidade Exemplo, SP'],
      ['LM Hub_RJ_Porto Modelo_ Bairro Amostra', 'Porto Modelo - Bairro Amostra, RJ'],
      ['LM Hub_GO_Vila Amostra_ Jd. Exemplo_02', 'Vila Amostra - Jd. Exemplo, GO'],
      ['FM Hub_3PL_PR_Exemplo_01', 'Exemplo, PR'],
      ['FM Hub_3PL_SP_XX_Vila_Amostra-02', 'XX - Vila - Amostra, SP'],
      ['XPT_MA_Porto Modelo Norte', 'Porto Modelo Norte, MA'],
    ]) expect(spxBrHubPlace(code!), code).toBe(place);
    // Another code, or a place already read, stays as it is.
    for (const text of ['SoC_XX_Exemplo', 'SoC_SP_01', 'Cidade Exemplo - SP', 'Exemplo, ES', '']) expect(spxBrHubPlace(text)).toBe(text);

    const fleet = fixture('fleet-delivered') as unknown as { data: { tracking_list: Record<string, unknown>[] } };
    fleet.data.tracking_list = [
      { timestamp: 1_779_090_100, status: 'SOC_Received', message: '[SoC_ES_Exemplo_A1] Seu pacote foi recebido pelo centro de triagem' },
      { timestamp: 1_779_090_000, status: 'SOC_LHUnloading', message: '[TO20260517TEST1] unloading at [SoC_ES_Exemplo_A1] via Linehaul Trip [LT0TEST00001A1]' },
      { timestamp: 1_779_080_000, status: 'FMHub_LHTransporting', message: 'Pacote [TO20260517TEST1] está sendo transportado para [SoC_ES_Exemplo_A1]' },
    ];
    // The unloading still leaves for the hub's own scan there.
    expect(parseSpxBrFleet(fleet, 'BR2600000000045').events!.map((event) => [event.provider_code, event.location ?? null, event.description])).toEqual([
      ['SOC_Received', 'Exemplo, ES', 'Seu pacote foi recebido pelo centro de triagem'],
      ['FMHub_LHTransporting', null, 'Pacote está sendo transportado para Exemplo, ES'],
    ]);

    const policy = sameInstantIdentityPolicy('spx-br', { supportsScanMatching: true });
    const received = { stage: 'in_transit', description: 'Seu pacote foi recebido pelo centro de triagem', location: 'Exemplo, ES', providerCode: 'SOC_Received' };
    expect(policy?.matches?.(received, { ...received, location: 'SoC_ES_Exemplo_A1' })).toBe(true);
    expect(policy?.matches?.(received, { ...received, location: 'SoC_SP_Exemplo' })).toBe(false);
    const leaving = { stage: 'in_transit', description: 'Pacote está sendo transportado para Exemplo, ES', location: '', providerCode: 'FMHub_LHTransporting' };
    expect(policy?.matches?.(leaving, { ...leaving, description: 'Pacote está sendo transportado para SoC_ES_Exemplo_A1' })).toBe(true);
    const round = { stage: 'out_for_delivery', description: '[Porto Modelo, RJ] Seu pacote está sendo entregue pelo entregador', location: '', providerCode: 'Delivering' };
    expect(policy?.matches?.(round, { ...round, description: '[LM Hub_RJ_Porto Modelo] Seu pacote está sendo entregue pelo entregador' })).toBe(true);
    expect(policy?.matches?.(round, { ...round, description: '[LM Hub_SP_Porto Modelo] Seu pacote está sendo entregue pelo entregador' })).toBe(false);
    // A round stored before it had a place takes its hub's.
    expect(policy?.matches?.({ ...round, location: 'Porto Modelo, RJ' }, round)).toBe(true);
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'Delivering', description: round.description })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it('reads the bare "Delivering" of the order\'s creation as transit, and only a hub\'s round as out for delivery', () => {
    const fleet = fixture('fleet-delivered') as unknown as { data: { tracking_list: Record<string, unknown>[] } };
    const line = 'Seu pacote está sendo entregue pelo entregador';
    fleet.data.tracking_list = [
      { timestamp: 1_779_050_000, status: 'Delivering', message: line },
      { timestamp: 1_779_000_000, status: 'Created', message: 'O pedido foi criado' },
    ];
    expect(parseSpxBrFleet(fleet, FLEET)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      events: [{ provider_code: 'Delivering', stage: 'in_transit', description: line }, { provider_code: 'Created', stage: 'registered' }] });
    expect(parseSpxBrFleet(fleet, FLEET).events!.some((event) => event.location)).toBe(false);
    for (const [hub, place] of [['OF Hub_SP_Exemplo', 'Exemplo, SP'], ['XPT_SP_Exemplo', 'Exemplo, SP'], ['LM Hub_RJ_Porto Modelo', 'Porto Modelo, RJ']]) {
      fleet.data.tracking_list = [{ timestamp: 1_779_140_000, status: 'Delivering', message: `[${hub}] ${line}` }, ...fleet.data.tracking_list.slice(-2)];
      expect(parseSpxBrFleet(fleet, FLEET), hub).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
        events: [{ provider_code: 'Delivering', stage: 'out_for_delivery', location: place, description: `[${place}] ${line}` }, { stage: 'in_transit' }, { stage: 'registered' }] });
    }
    // Stored rows read again the same way.
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'Delivering', description: line })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'Delivering', description: `[OF Hub_SP_Exemplo] ${line}` }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it('keeps the order lookup’s answer unless the fleet feed holds the parcel or says it has no scans', async () => {
    const lookup = (fleet: unknown, number = FLEET) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(NOT_HELD)).mockResolvedValueOnce(reply(fleet));
      return carrier(fetcher).track({ number });
    };
    // The orders' own answer that they do not hold the number is no outage.
    const held = { kind: 'indeterminate', reason: 'portal_not_found', message: 'SPX Express Brazil\'s orders do not hold the number' };
    await expect(lookup({ retcode: -1217, message: 'No order tracking information current now', data: null }))
      .rejects.toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError' });
    // The feed answers an unknown number with a server error, a rejected checksum with empty data.
    await expect(lookup({ retcode: -1000, message: 'Server error. Please try again later.', data: {} })).rejects.toMatchObject(held);
    await expect(lookup({ retcode: 0, message: '', data: {} })).rejects.toMatchObject(held);
    await expect(lookup(fixture('fleet-delivered'), 'BR2600000000053')).rejects.toMatchObject(held);
    await expect(lookup({ action_type: 2, redirect_to_error_page: true })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup({ retcode: 0, data: { sls_tracking_number: FLEET, tracking_list: 'scans' } })).rejects.toMatchObject({ kind: 'schema' });
    // A number the orders hold without scans ends the lookup.
    const empty = vi.fn<typeof fetch>().mockResolvedValue(reply({ retcode: 0, data: { fulfillment_info: {} } }));
    await expect(carrier(empty).track({ number: UNKNOWN })).rejects.toMatchObject({ name: 'NoHistoryError' });
    expect(empty).toHaveBeenCalledTimes(1);
  });

  it('asks the fleet feed for a number the order index finds none of, and keeps not found unless the feed holds it', async () => {
    const lookup = (fleet: unknown, number = FLEET) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('not-found'))).mockResolvedValueOnce(reply(fleet));
      return { fetcher, result: carrier(fetcher).track({ number }) };
    };
    // A domestic parcel only the feed holds, its confiscation sent with an empty message.
    const fleet = fixture('fleet-delivered') as unknown as { data: { tracking_list: Record<string, unknown>[] } };
    fleet.data.tracking_list = [{ timestamp: 1_779_300_000, status: 'Start_Confiscation', message: '' }, fleet.data.tracking_list.at(-1)!];
    const held = lookup(fleet);
    await expect(held.result).resolves.toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map',
      last_status_text: 'Parcel has entered confiscation process' });
    expect(held.fetcher).toHaveBeenCalledTimes(2);
    // The feed's server error for an unknown number, or another shipment, leaves the index's not found.
    for (const body of [FLEET_UNKNOWN, fixture('fleet-delivered')]) {
      await expect(lookup(body, UNKNOWN).result).rejects.toMatchObject({ kind: 'not_found' });
    }
    // A status the feed sends without words and the map does not know is still a changed reply.
    fleet.data.tracking_list = [{ timestamp: 1_779_300_000, status: 'Start_Something', message: '' }];
    expect(() => parseSpxBrFleet(fleet, FLEET)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects a changed fleet reply', () => {
    const fleet = () => fixture('fleet-delivered') as unknown as { data: { tracking_list: Row[] } & Row } & Row;
    for (const change of [
      (body: Row) => { delete body.retcode; },
      (body: Row) => { body.data = 'shipment'; },
      (body: { data: Row }) => { delete body.data.sls_tracking_number; },
      (body: { data: { tracking_list: Row[] } }) => { body.data.tracking_list = Array.from({ length: 1001 }, () => body.data.tracking_list[0]!); },
      (body: { data: { tracking_list: Row[] } }) => { body.data.tracking_list[0] = 'scan' as never; },
      (body: { data: { tracking_list: Row[] } }) => { body.data.tracking_list[0]!.status = 'Delivered now'; },
      (body: { data: { tracking_list: Row[] } }) => { delete body.data.tracking_list[0]!.message; },
      (body: { data: { tracking_list: Row[] } }) => { body.data.tracking_list[0]!.message = '[LM Hub_RJ_Porto Modelo] '; },
      (body: { data: { tracking_list: Row[] } }) => { body.data.tracking_list[0]!.timestamp = 1_779_110_000_000; },
    ]) {
      const body = fleet();
      change(body);
      expect(() => parseSpxBrFleet(body, FLEET)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    // The feed's English lines name the recipient last, in brackets.
    const english = fleet();
    english.data.tracking_list[0]!.message = '[LM Hub_RJ_Porto Modelo] Your parcel has been delivered [Destinatária Sintética]';
    const delivered = parseSpxBrFleet(english, FLEET);
    expect(delivered).toMatchObject({ signed_by: 'Destinatária Sintética' });
    expect(delivered.events![0]).toMatchObject({ description: 'Your parcel has been delivered [Destinatária Sintética]', stage: 'delivered' });
    expect(() => parseSpxBrFleet({ ...fleet(), data: { ...fleet().data, tracking_list: [] } }, FLEET)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('keeps an unknown number, a moved route, a gateway page and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    // The fleet feed, asked next, answers an unknown number with a server error.
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('not-found'))).mockResolvedValueOnce(reply(FLEET_UNKNOWN));
    await expect(carrier(unknown).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    // The tracker reads a missing parcel from a 200 reply: a 404 or a redirect is a moved route.
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://spx.com.br/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<!doctype html><html><title>Verify</title></html>', { headers: { 'Content-Type': 'text/html' } }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('{"retcode":0,')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a known number with its last scan and the unknown-number answer, and asks nothing for another layout', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('delivered')))
      .mockResolvedValueOnce(reply(fixture('not-found'))).mockResolvedValueOnce(reply(FLEET_UNKNOWN));
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-05-19T12:53:20.000Z', finished: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('PH2600000000011')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('rejects numbers SPX Brazil does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['BR260000000001', 'BR26000000000111', 'BR26000000000AX', 'SPXBR2600000000011', '5964000000000000001', 'SPXLM0000001']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    // A label's SPXLM part alone, which the orders do not hold: the reader is asked for the shipment number before it.
    await expect(carrier(fetcher).track({ number: 'spxlm 0000 0001' })).rejects.toMatchObject({ kind: 'invalid_input',
      message: expect.stringContaining('shipment number printed before SPXLM') });
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSpxBrNumber('br 2600 0000 0002 x')).toBe(IN_TRANSIT);
  });

  it('ends a hanging read inside the budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const started = Date.now();
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { budgetMs: 60 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('routes a number filed under SPX Express Brazil, or one its recognition confirms, to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'spx-br' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'spx-br', source: 'spx-br', result: { current_stage: 'delivered' } });
    // Recognition settles on a carrier whose parcel moved lately.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-05-20T00:00:00Z'));
      await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 }))
        .resolves.toMatchObject({ carrier: 'spx-br', source: 'spx-br' });
    } finally {
      vi.useRealTimers();
    }
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith(SPX_BR_API))).toBe(true);
  });
});

describe('SPX Express Brazil numbers', () => {
  it('names SPX Brazil for its layout', () => {
    for (const number of [DELIVERED, IN_TRANSIT]) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'spx-br', confidence: 'high', candidates: ['spx-br'] });
    }
  });

  it("names SPX Brazil for a label's SPXLM part typed alone, for its adapter to refuse, and nothing else in that layout", () => {
    expect(detectCarrierMatch('SPXLM00000001')).toMatchObject({ carrier: 'spx-br', confidence: 'high', candidates: ['spx-br'] });
    for (const number of ['SPXLM0000001', 'SPXLM000000001', 'SPXLX00000001', 'SPXBR00000001']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('spx-br');
    }
  });
});

describe('SPX Express Brazil status vocabulary', () => {
  it('records every code and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBe(entry.stage);
      expect(spxBrStage(entry.code, entry.wording)?.stage, entry.code).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'F600', description: 'Pedido em rota de entrega' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'F650', description: 'Houve um imprevisto durante a entrega do seu pedido' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'F653', description: 'Insucesso na entrega por endereço incorreto.' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'F777', description: 'Aviso sintético' })).toEqual({ kind: 'unknown' });
    // A sorting centre's pickup at the drop-off point is the parcel's collection, as a first-mile hub's.
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'SOC_Pickup_Done', description: 'Seu pacote foi coletado' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // A transit status on the way back to the seller reads like F671-F680; a status with no transit reading stays unknown.
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'Return_SOC_LHTransporting', description: 'Pacote está sendo transportado' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'Return_Delivered', description: 'Sintético' })).toEqual({ kind: 'unknown' });
    // A code the map does not know falls to the shared wording rules.
    expect(spxBrStage('F981', 'Pedido entregue')).toMatchObject({ stage: 'delivered' });
    expect(spxBrStage('3PL_Delivered', '[00000] Pacote foi entregue')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(spxBrStage('F777', 'Aviso sintético')).toBeNull();
  });
});

it('reads the round’s end once when A106 and F650 both report it, and A106 alone as that end', () => {
  const row = (tracking_code: string, actual_time: number, description = 'Sintético') =>
    ({ tracking_code, tracking_name: 'Sintético', description, actual_time, display_flag: 1 });
  const history = (...records: Row[]) => parseSpxBr(changed('in-transit', (tracking) => { tracking.records = records; }), IN_TRANSIT);
  const both = history(row('F600', 1_779_190_000), row('F650', 1_779_180_000), row('A106', 1_779_170_000), row('F600', 1_779_160_000),
    row('F599', 1_779_150_000));
  expect(both.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
    ['F600', 'out_for_delivery', 'carrier_map'], ['F650', 'failed_attempt', 'carrier_map'], ['A106', 'out_for_delivery', 'none'],
    ['F600', 'out_for_delivery', 'carrier_map'], ['F599', 'in_transit', 'carrier_map']]);
  const alone = history(row('F600', 1_779_190_000), row('A106', 1_779_170_000), row('F600', 1_779_160_000));
  expect(alone.events?.[1]).toMatchObject({ provider_code: 'A106', stage: 'failed_attempt', stage_source: 'carrier_map' });
  // Worded as still with the courier for a try the same day, the round goes on.
  expect(history(row('A106', 1_779_170_000, 'Seu pedido segue com o motorista para tentativa no dia de hoje.'), row('F600', 1_779_160_000)))
    .toMatchObject({ current_stage: 'out_for_delivery' });
  // While A106 is the newest, the round failed.
  expect(history(row('A106', 1_779_170_000), row('F600', 1_779_160_000))).toMatchObject({ current_stage: 'failed_attempt' });
});

it('adds the reason the reply gives beside a failed delivery, which the page words the same whatever happened', () => {
  const wording = 'Houve um imprevisto durante a entrega do seu pedido e, por isso, ela não pôde ser concluída hoje. Estamos reorganizando a rota.';
  const attempt = (reason_code: string, reason_desc: string, over: Row = {}) => parseSpxBr(changed('in-transit', (tracking) => {
    tracking.records = [{ tracking_code: 'F650', tracking_name: 'Delivery Attempt Failed', description: wording, reason_code, reason_desc,
      actual_time: 1_779_180_000, display_flag: 1, ...over }];
  }), IN_TRANSIT).events![0]!;
  const absent = attempt('R169', 'Cliente Ausente');
  expect(absent).toMatchObject({ description: `${wording} Motivo: Cliente Ausente`, stage: 'failed_attempt', stage_source: 'carrier_map' });
  expect(statusMapAnswer({ carrier: 'spx-br', providerCode: 'F650', description: absent.description! })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  // No reason, SPX's filler for none, or one the wording gives already.
  for (const [code, reason] of [['', ''], ['R00', 'R00'], ['R140', 'Imprevisto durante a entrega']]) expect(attempt(code!, reason!).description).toBe(wording);
  // Another scan's reason stays out: a round's or a collection's wording says what there is to say.
  expect(attempt('R169', 'Cliente Ausente', { tracking_code: 'F600', description: 'Pedido em rota de entrega' }).description).toBe('Pedido em rota de entrega');

  // An attempt stored without its reason keeps its row.
  const policy = sameInstantIdentityPolicy('spx-br', { supportsScanMatching: true });
  const incoming = { stage: 'failed_attempt', description: absent.description!, location: '', providerCode: 'F650' };
  expect(policy?.matches?.(incoming, { ...incoming, description: wording })).toBe(true);
  expect(policy?.matches?.(incoming, { ...incoming, description: 'Insucesso na entrega por endereço incorreto.' })).toBe(false);
  expect(policy?.matches?.(incoming, { ...incoming, description: wording, providerCode: 'A106' })).toBe(false);
});

it('reads the return to the seller from F988 and the sorting scans after it as the way back, until a round', () => {
  expect(['F988', 'F999'].map(code => spxBrStage(code, '')?.stage)).toEqual(['exception', 'returned']);
  const row = (tracking_code: string, actual_time: number, description = 'Sintético') =>
    ({ tracking_code, tracking_name: 'Sintético', description, actual_time, display_flag: 1 });
  const history = (...records: Row[]) => parseSpxBr(changed('in-transit', (tracking) => { tracking.records = records; }), IN_TRANSIT);
  const back = history(row('F540', 1_779_160_000), row('F510', 1_779_150_000),
    row('F988', 1_779_140_000, 'Pedido será devolvido ao vendedor. Por favor, aguarde.'), row('F510', 1_779_130_000), row('F100', 1_779_120_000));
  expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
  expect(back.events?.map(event => event.stage)).toEqual(['exception', 'exception', 'exception', 'in_transit', 'accepted']);
  expect(back.events?.map(event => event.provider_leg)).toEqual(['return', 'return', 'return', undefined, undefined]);
  // A delivery round after it takes the parcel to the buyer again, and the scans before the round too.
  const again = history(row('F600', 1_779_170_000), row('F540', 1_779_160_000), row('F988', 1_779_140_000), row('F100', 1_779_120_000));
  expect(again).toMatchObject({ current_stage: 'out_for_delivery' });
  expect(again.events?.map(event => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'exception', 'accepted']);
});
