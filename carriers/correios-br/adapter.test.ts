import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/delivered.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { carrierErrorKind, InvalidInputError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { DIRECT_REST_MS } from '../../core/runner/directRest.js';
import { type TrawlCapturedResponse, TrawlClient } from '../../core/transport/trawl.js';
import { CORREIOS_BROWSER_READS, CORREIOS_BROWSER_WINDOW_MS, CORREIOS_BURST_READS, CORREIOS_BURST_WINDOW_MS, CorreiosTracker } from './adapter.js';
import { isCorreiosCaptchaError, normalizeCorreiosNumber, parseCorreios } from './parser.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { classifyCorreiosStatus, classifyCorreiosWording } from './status.js';

const NUMBER = 'AA000000005BR';
const HOME = 'https://rastreamento.correios.com.br/app/index.php';
const IMAGE = 'https://rastreamento.correios.com.br/core/securimage/securimage_show.php';
const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
const image = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });
const clone = () => structuredClone(fixture);
const scan = (code: string, kind: string, description: string, clock: unknown) => ({ codigo: code, tipo: kind, descricao: description, dtHrCriado: clock });

function portal(payload: unknown = fixture, recorder?: StepRecorder) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const fetcher = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(raw));
    calls.push({ url, init });
    if (url.href === HOME) {
      const response = new Response('<html>Tracking portal</html>', { headers: { 'Set-Cookie': 'PHPSESSID=synthetic-session; Path=/; Secure; HttpOnly' } });
      Object.defineProperty(response, 'url', { value: HOME });
      return response;
    }
    if (url.href === IMAGE) return image();
    return json(payload);
  }) as unknown as typeof fetch;
  const solveCaptcha = vi.fn(async () => 'a1b2');
  return { tracker: new CorreiosTracker({ fetcher, solveCaptcha, recorder }), calls, fetcher, solveCaptcha };
}

describe('Correios parser', () => {
  it('projects explicit zoned history and composite scan meanings, with the recipient, without tokens or proof images', () => {
    const result = normalizeCarrierResult(parseCorreios(fixture, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-05T16:10:47-03:00', delivered_at: '2026-01-05T16:10:47-03:00', expected_delivery: null, receiver_name: 'JANE EXAMPLE' });
    expect(result).not.toHaveProperty('pickup_point');
    expect(result.events).toHaveLength(7);
    expect(result.events?.[0]).toEqual({ description: 'Objeto entregue ao destinatário', provider_code: 'BDE/01', time: '2026-01-05T16:10:47-03:00', location: 'Cidade Exemplo, SP, BR', stage: 'delivered' });
    expect(result.events?.[2]!.stage).toBe('exception');
    expect(result.events?.[3]!.stage).toBe('exception');
    // Posted after its customs declaration: an import's hand-over abroad.
    expect(result.events?.[5]!.stage).toBe('in_transit');
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    // Beside Correios's own, the entries hold copies in a provider's English or German, which the shared rules stage.
    for (const row of statuses.entries) if (row.code || row.language === 'pt') expect((row.code ? classifyCorreiosStatus(row.code) : classifyCorreiosWording(row.wording))?.stage, row.wording).toBe(row.stage);
    expect(classifyCorreiosStatus('BDE/97')).toBeUndefined();
  });

  it('reads a universal provider\'s copy by the wording Correios gives a recorded code', () => {
    const answer = (providerCode: string | null, description: string) => statusMapAnswer({ carrier: 'correios-br', providerCode, description });
    expect(answer('InfoReceived', 'Objeto postado')).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(answer(null, 'Objeto recebido na unidade de exportação no país de origem')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer(null, 'Objeto entregue ao destinatário')).toEqual({ kind: 'mapped', stage: 'delivered' });
    // Correios's own code decides, even an unrecorded one.
    expect(answer('BDE/97', 'Objeto postado')).toEqual({ kind: 'unknown' });
    expect(answer(null, 'Synthetic wording')).toEqual({ kind: 'unknown' });
    // A wording Correios documents without a code reads alike in a copy and under a code not recorded.
    expect(answer(null, 'Aguardando pagamento')).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(answer('XYZ/99', 'Aguardando pagamento')).toEqual({ kind: 'mapped', stage: 'customs' });
    // A recorded code still decides over it.
    expect(answer('BDE/01', 'Aguardando pagamento')).toEqual({ kind: 'mapped', stage: 'delivered' });
    // The delivery recorded by another unit after the delivering unit's own.
    expect(answer('BDR/01', 'Objeto entregue ao destinatário')).toEqual({ kind: 'mapped', stage: 'delivered' });
    // Correios withdrawing the scan before it: the history gives its stage, not the map.
    const withdrawn = answer('EST/11', 'Favor desconsiderar a informação anterior');
    expect(withdrawn.kind === 'intentional_gap' && withdrawn.note).toContain('the stage the item had before the scan it withdraws');
  });

  it("reads the types of Correios's event list, alike for the three units that record an outcome", () => {
    const listed: [string, string, string][] = [
      ['BDE/50', 'Objeto roubado dos Correios', 'exception'],
      ['BDI/80', 'Objeto não localizado no fluxo postal', 'exception'],
      ['BDE/28', 'Objeto e/ou conteúdo avariado', 'exception'],
      ['BDE/26', 'Prazo de retirada pelo destinatário encerrado', 'exception'],
      ['BDE/04', 'Objeto não entregue - cliente recusou-se a receber o objeto', 'exception'],
      ['BDE/21', 'Objeto não entregue - carteiro não atendido', 'failed_attempt'],
      ['BDI/77', 'Objeto disponível em locker', 'ready_for_pickup'],
      ['FC/57', 'Aguardando retirada em locker', 'ready_for_pickup'],
      ['OEC/02', 'Objeto saiu para entrega em locker', 'out_for_delivery'],
      ['FC/34', 'Objeto encaminhado para fiscalização - VIGIAGRO', 'customs'],
      ['PAR/34', 'Liberado sem tributação', 'in_transit'],
      ['CO/05', '1ª tentativa de coleta sem sucesso', 'registered'],
      ['BDR/14', 'Objeto entregue ao remetente', 'returned'],
    ];
    const answer = (providerCode: string | null, description: string) => statusMapAnswer({ carrier: 'correios-br', providerCode, description });
    expect(listed.map(([code, wording]) => [code, wording, classifyCorreiosStatus(code)?.stage])).toEqual(listed);
    // A provider's copy of the words "pickup by the recipient" is no delivery when their term is over.
    expect(answer(null, 'Prazo de retirada pelo destinatário encerrado')).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(answer('BDE/79', 'Objeto entregue ao contratante').kind).toBe('intentional_gap');
    // The number of a missing address the replies gave under BDR/98 stands over the list's lost item.
    expect([classifyCorreiosStatus('BDE/98')?.stage, classifyCorreiosStatus('BDR/98')?.stage]).toEqual(['exception', 'failed_attempt']);

    const at = (time: string) => ({ date: `2026-01-0${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const back = parseCorreios({ ...fixture, eventos: [
      scan('RO', '01', 'Objeto em trânsito - por favor aguarde', at('8 09:00:00')),
      scan('BDE', '05', 'Objeto em devolução', at('7 15:20:00')),
      scan('EST', '01', 'Favor desconsiderar a informação anterior', at('7 10:00:01')),
      scan('BDE', '01', 'Objeto entregue ao destinatário', at('7 10:00:00')),
      scan('OEC', '01', 'Objeto saiu para entrega ao destinatário', at('7 08:00:00')),
    ] }, NUMBER);
    expect(back).not.toHaveProperty('delivered_at');
    expect(back.events!.slice(1, 3)).toMatchObject([{ stage: 'exception', return_state: 'under_way' }, { stage: 'out_for_delivery' }]);
  });

  it('names who received a delivered item, as the portal does under its scan', () => {
    const [delivered, ...older] = fixture.eventos;
    const signed = { ...delivered!, primeiroNomeRecebedor: 'SAMPLE' };
    expect(parseCorreios({ ...fixture, eventos: [signed, ...older] }, NUMBER)).toMatchObject({ status: 'delivered', signed_by: 'SAMPLE' });
    expect(parseCorreios({ ...fixture, eventos: [{ ...delivered!, primeiroNomeRecebedor: null }, ...older] }, NUMBER)).not.toHaveProperty('signed_by');
    // A delivery Correios withdrew was received by no one.
    const withdrawn = scan('EST', '11', 'Favor desconsiderar a informação anterior', { date: '2026-01-05 16:10:48.000000', timezone_type: 3, timezone: 'America/Sao_Paulo' });
    expect(parseCorreios({ ...fixture, eventos: [withdrawn, signed, ...older] }, NUMBER)).not.toHaveProperty('signed_by');
  });

  it('puts an item back where it was before a scan Correios withdraws a second later', () => {
    const clock = (time: string) => ({ date: `2026-01-07 ${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const history = [
      scan('EST', '11', 'Favor desconsiderar a informação anterior', clock('11:00:01')),
      scan('BDE', '01', 'Objeto entregue ao destinatário', clock('11:00:00')),
      scan('OEC', '01', 'Objeto saiu para entrega ao destinatário', clock('09:00:00')),
      scan('RO', '01', 'Objeto em transferência - por favor aguarde', clock('08:00:00')),
    ];
    const withdrawn = parseCorreios({ codObjeto: NUMBER, situacao: 'T', eventos: history }, NUMBER);
    expect(withdrawn).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(withdrawn.delivered_at).toBeUndefined();
    expect(withdrawn.events?.map((event) => event.stage)).toEqual(['out_for_delivery', 'delivered', 'out_for_delivery', 'in_transit']);
    // The next scan says what happened.
    const attempted = parseCorreios({ codObjeto: NUMBER, situacao: 'T', eventos: [
      scan('BDR', '20', 'Objeto não entregue - carteiro não atendido', clock('11:20:00')), ...history] }, NUMBER);
    expect(attempted).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    // With nothing before the withdrawn scan, no stage is made up.
    expect(parseCorreios({ codObjeto: NUMBER, eventos: history.slice(0, 2) }, NUMBER).current_stage).toBeUndefined();
  });

  it('names the unit an item waits at or was collected from, by its name and address', () => {
    const clock = { date: '2026-01-07 10:00:00.000000', timezone_type: 3, timezone: 'America/Sao_Paulo' };
    const waiting = (unidade: unknown) => ({ ...scan('LDI', '01', 'Objeto aguardando retirada no endereço indicado', clock), unidade });
    const endereco = { logradouro: 'Rua Exemplo', numero: '100', complemento: 'Loja 2', bairro: 'Centro Exemplo', cidade: 'Cidade Exemplo', uf: 'SP' };
    const read = (unidade: unknown) => parseCorreios({ ...fixture, eventos: [waiting(unidade), ...fixture.eventos] }, NUMBER);
    expect(read({ nome: 'AC Exemplo', endereco })).toMatchObject({ current_stage: 'ready_for_pickup',
      pickup_point: 'AC Exemplo\nRua Exemplo, 100 - Loja 2, Centro Exemplo, Cidade Exemplo - SP' });
    expect(read({ nome: '', endereco: { ...endereco, numero: '', complemento: null, bairro: null } }).pickup_point).toBe('Rua Exemplo, Cidade Exemplo - SP');
    // A unit without a name goes by its kind.
    expect(read({ nome: '', tipo: 'Agência dos Correios', endereco }).pickup_point).toBe('Agência dos Correios\nRua Exemplo, 100 - Loja 2, Centro Exemplo, Cidade Exemplo - SP');
    // The collection limit under the scan, in either way the portal writes its days.
    for (const dataLimiteRetirada of ['14/01/2026', '2026-01-14 23:59:59']) {
      expect(parseCorreios({ ...fixture, eventos: [{ ...waiting({ endereco }), dataLimiteRetirada }, ...fixture.eventos] }, NUMBER).pickup_deadline).toBe('2026-01-14');
    }
    // The limit of an earlier wait is not the current one's.
    const again = { ...waiting({ endereco }), dtHrCriado: { ...clock, date: '2026-02-20 10:00:00.000000' } };
    const between = scan('OEC', '01', 'Objeto saiu para entrega ao destinatário', { ...clock, date: '2026-02-19 10:00:00.000000' });
    const limited = { ...waiting({ endereco }), dataLimiteRetirada: '14/01/2026' };
    const second = parseCorreios({ ...fixture, eventos: [again, between, limited, ...fixture.eventos] }, NUMBER);
    expect(second.current_stage).toBe('ready_for_pickup');
    expect(second).not.toHaveProperty('pickup_deadline');
    expect(parseCorreios({ ...fixture, eventos: [again, limited, ...fixture.eventos] }, NUMBER).pickup_deadline).toBe('2026-01-14');
    // A unit of which only the town is known is the scan's place, not a pickup point.
    expect(read({ tipo: 'Agência dos Correios', endereco: { cidade: 'Cidade Exemplo', uf: 'SP' } })).not.toHaveProperty('pickup_point');
    // The delivery after it is the collection there; after another round, it was brought to the door.
    const later = (code: string, subtype: string, description: string, day: string) => ({ ...scan(code, subtype, description, { ...clock, date: `2026-01-${day} 10:00:00.000000` }),
      unidade: { nome: 'CDD Exemplo', endereco: { ...endereco, logradouro: 'Rua do Centro' } } });
    const after = (...rows: unknown[]) => parseCorreios({ ...fixture, eventos: [...rows, waiting({ nome: 'AC Exemplo', endereco }), ...fixture.eventos] }, NUMBER);
    const delivered = later('BDE', '01', 'Objeto entregue ao destinatário', '09');
    expect(after(delivered)).toMatchObject({ current_stage: 'delivered', pickup_point: expect.stringMatching(/^AC Exemplo\nRua Exemplo, 100/) });
    const round = later('OEC', '01', 'Objeto saiu para entrega ao destinatário', '08');
    expect(after(round)).not.toHaveProperty('pickup_point');
    expect(after(delivered, round)).not.toHaveProperty('pickup_point');
  });

  it('holds an import in customs while Correios waits for its taxes or fee, whatever code the scan carries', () => {
    const clock = { date: '2026-01-07 10:00:00.000000', timezone_type: 3, timezone: 'America/Sao_Paulo' };
    for (const description of ['Aguardando pagamento', 'AGUARDANDO PAGAMENTO']) {
      const result = parseCorreios({ ...fixture, eventos: [scan('XYZ', '99', description, clock), ...fixture.eventos] }, NUMBER);
      expect(result, description).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: description });
      expect(result.events?.[0], description).toMatchObject({ provider_code: 'XYZ/99', stage: 'customs' });
    }
    // Only the whole wording: a longer one and an unrecorded code alone stay unread.
    for (const description of ['Aguardando pagamento confirmado', 'Objeto em trânsito']) {
      const result = parseCorreios({ ...fixture, eventos: [scan('XYZ', '99', description, clock), ...fixture.eventos] }, NUMBER);
      expect(result, description).toMatchObject({ status: 'unknown' });
      expect(result.current_stage, description).toBeUndefined();
    }
  });

  it('names the unit where an item waits for collection, with its address', () => {
    const clock = { date: '2026-01-07 10:00:00.000000', timezone_type: 3, timezone: 'America/Sao_Paulo' };
    const waiting = { ...scan('LDI', '01', 'Objeto aguardando retirada no endereço indicado', clock), unidade: { endereco: { cidade: 'Cidade Exemplo', uf: 'SP' } } };
    const result = parseCorreios({ ...fixture, eventos: [waiting, ...fixture.eventos] }, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    expect(result.events?.[0]).toMatchObject({ provider_code: 'LDI/01', location: 'Cidade Exemplo, SP, BR', stage: 'ready_for_pickup' });
    // A town alone names no point.
    expect(result).not.toHaveProperty('pickup_point');
    const named = { ...waiting, unidade: { nome: 'AGENCIA EXEMPLO', endereco: { cidade: 'Cidade Exemplo', uf: 'SP', logradouro: 'Rua Exemplo', codigoPostal: '00000-000' } } };
    expect(parseCorreios({ ...fixture, eventos: [named, ...fixture.eventos] }, NUMBER))
      .toMatchObject({ pickup_point: 'AGENCIA EXEMPLO\nRua Exemplo, Cidade Exemplo - SP, 00000-000' });
  });

  it('reads an item posted for abroad through export customs and a receipt without a unit address', () => {
    const clock = (date: string) => ({ date: `${date}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const result = parseCorreios({ ...fixture, eventos: [
      scan('PAR', '15', 'Objeto recebido em', clock('2026-01-08 09:00:00')),
      scan('RO', '01', 'Objeto em transferência - por favor aguarde', clock('2026-01-06 18:00:00')),
      scan('PAR', '04', 'Objeto encaminhado para fiscalização aduaneira de exportação', clock('2026-01-05 15:00:00')),
      scan('PO', '01', 'Objeto postado', clock('2026-01-05 10:00:00')),
    ] }, NUMBER);
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['PAR/15', 'in_transit'], ['RO/01', 'in_transit'], ['PAR/04', 'customs'], ['PO/01', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Objeto recebido' });
    // The receipt's wording ends where its unit goes; with no unit the "em" goes too.
    expect(result.events?.[0]).toMatchObject({ description: 'Objeto recebido' });
    expect(result.events?.[0]).not.toHaveProperty('location');
    // The recipient paid the import's taxes or fee: the item leaves customs for delivery.
    const paid = parseCorreios({ ...fixture, eventos: [scan('PAR', '31', 'Pagamento confirmado', clock('2026-01-09 10:00:00'))] }, NUMBER);
    expect(paid.events?.[0]).toMatchObject({ provider_code: 'PAR/31', stage: 'in_transit' });
    // In transit between units under a code of its own, after a change of route for content that cannot fly.
    const rerouted = parseCorreios({ ...fixture, eventos: [
      scan('CAR', '05', 'Objeto em trânsito - por favor aguarde', clock('2026-01-11 17:00:00')),
      scan('FC', '52', 'Objeto com conteúdo restrito ou tem limitação de transporte aéreo', clock('2026-01-10 15:30:00')),
    ] }, NUMBER);
    expect(rerouted.events?.map((event) => [event.provider_code, event.stage])).toEqual([['CAR/05', 'in_transit'], ['FC/52', 'in_transit']]);
  });

  it('requires one exact response identity and structurally complete bounded scans', () => {
    expect(normalizeCorreiosNumber('aa 000000005 br')).toBe(NUMBER);
    for (const raw of ['AA000000000BR', '123', '', 'AA000000005BR?']) expect(() => normalizeCorreiosNumber(raw)).toThrow(InvalidInputError);
    for (const payload of [null, [], {}, { ...fixture, codObjeto: 'BB000000005BR' }, { ...fixture, eventos: null }, { ...fixture, eventos: [null] },
      { ...fixture, eventos: [scan('BDE', '', 'Incomplete', null)] }, { ...fixture, eventos: [scan('BDE', '01', '', null)] },
      { ...fixture, eventos: Array(501).fill(fixture.eventos[0]) }]) expect(() => parseCorreios(payload, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCorreios({ ...fixture, eventos: [] }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps newest unknown, malformed and missing clocks before older delivery scans', () => {
    for (const clock of [null, { date: 'Not supplied' }, { date: '2026-02-30 15:00:00.000000', timezone_type: 3, timezone: 'America/Sao_Paulo' }]) {
      const result = parseCorreios({ ...fixture, eventos: [scan('BDE', '97', 'New unmapped scan', clock), ...fixture.eventos] }, NUMBER);
      expect(result).toMatchObject({ status: 'unknown', last_status_text: 'New unmapped scan', last_update: null });
      expect(result.current_stage).toBeUndefined();
      expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.provider_code).toBe('BDE/97');
      expect(result.events?.[0]!.time).toBeUndefined();
      if (clock?.date) expect(result.events?.[0]!.provider_time_text).toBe(clock.date);
    }
  });

  it('trusts per-row zones but keeps missing, invalid, repeated and nonexistent clocks local', () => {
    const clock = { date: '2026-01-05 16:10:47.000000', timezone_type: 3, timezone: 'America/Manaus' };
    expect(parseCorreios({ ...fixture, eventos: [scan('BDE', '01', 'Delivery', clock)] }, NUMBER).last_update).toBe('2026-01-05T16:10:47-04:00');
    for (const raw of [clock.date, { date: clock.date }, { ...clock, timezone_type: 1 }, { ...clock, timezone: 'Invalid/Zone' },
      { date: '2026-11-01 01:30:00.000000', timezone_type: 3, timezone: 'America/New_York' },
      { date: '2026-03-08 02:30:00.000000', timezone_type: 3, timezone: 'America/New_York' }]) {
      const result = parseCorreios({ ...fixture, eventos: [scan('BDE', '01', 'Delivery', raw)] }, NUMBER);
      expect(result.last_update).toBeNull();
      expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.local_time).toMatch(/^2026-/);
      expect(result.events?.[0]!.time).toBeUndefined();
    }
  });

  it('reads returns to the sender, collection points, labels and the other delivery units', () => {
    const clock = { date: '2026-01-07 10:00:00.000000', timezone_type: 3, timezone: 'America/Sao_Paulo' };
    for (const [code, kind, description, status, stage] of [
      ['BDE', '23', 'Objeto entregue ao remetente', 'exception', 'returned'],
      ['OEC', '09', 'Objeto saiu para entrega ao remetente', 'exception', 'exception'],
      ['PAR', '24', 'Devolução determinada pela autoridade competente', 'exception', 'exception'],
      ['BDE', '20', 'Objeto não entregue - carteiro não atendido', 'exception', 'failed_attempt'],
      ['BDE', '99', 'Objeto não entregue - Endereço inexistente', 'exception', 'failed_attempt'],
      ['BDE', '06', 'Objeto não entregue - cliente desconhecido no local', 'exception', 'failed_attempt'],
      ['FC', '04', 'Objeto não entregue - endereço incorreto', 'exception', 'exception'],
      ['LDI', '02', 'Objeto aguardando retirada na Caixa Postal', 'in_transit', 'ready_for_pickup'],
      ['LDI', '01', 'Objeto aguardando retirada no endereço indicado', 'in_transit', 'ready_for_pickup'],
      ['BDI', '01', 'Objeto entregue ao destinatário', 'delivered', 'delivered'],
      ['BDI', '40', 'Importação não autorizada', 'exception', 'exception'],
      ['FC', '82', 'Etiqueta emitida', 'pending', 'registered'],
      ['FC', '03', 'Objeto em correção de rota', 'in_transit', 'in_transit'],
      ['PAR', '16', 'Objeto recebido pelos Correios do Brasil', 'in_transit', 'in_transit'],
      ['FC', '16', 'Necessidade de informar CPF/CNPJ do destinatário', 'in_transit', 'customs'],
    ] as const) {
      const result = parseCorreios({ ...fixture, eventos: [scan(code, kind, description, clock), ...fixture.eventos] }, NUMBER);
      expect(result).toMatchObject({ status, current_stage: stage });
      expect(result.events![0]!.return_state).toBe(['OEC/09', 'PAR/24'].includes(`${code}/${kind}`) ? 'under_way' : undefined);
    }
  });

  it('calls a return off when the scan that started it is withdrawn, and keeps one an earlier scan started', () => {
    const at = (time: string) => ({ date: `2026-01-07 ${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const withdrawn = [scan('EST', '11', 'Favor desconsiderar a informação anterior', at('10:00:01')),
      scan('OEC', '09', 'Objeto saiu para entrega ao remetente', at('10:00:00'))];
    const states = (...earlier: ReturnType<typeof scan>[]) =>
      parseCorreios({ ...fixture, eventos: [...withdrawn, ...earlier] }, NUMBER).events!.slice(0, 2).map((event) => [event.stage, event.return_state]);
    expect(states(scan('RO', '01', 'Objeto em transferência - por favor aguarde', at('09:00:00'))))
      .toEqual([['in_transit', 'called_off'], ['exception', 'under_way']]);
    expect(states(scan('PAR', '24', 'Devolução determinada pela autoridade competente', at('09:00:00'))))
      .toEqual([['exception', 'under_way'], ['exception', 'under_way']]);
  });

  it("reads the sending post's posting listed again at its dispatch as transit", () => {
    const at = (time: string) => ({ date: `2026-01-0${time}.000000`, timezone_type: 3, timezone: 'America/Santiago' });
    const result = parseCorreios({ ...fixture, eventos: [
      scan('PAR', '18', 'Objeto recebido na unidade de exportação no país de origem', at('4 08:00:00')),
      scan('PO', '01', 'Objeto postado', at('2 21:12:00')),
      scan('PO', '01', 'Objeto postado', at('2 10:43:00')),
    ] }, NUMBER);
    expect(result.events!.map(({ provider_code: code, stage }) => [code, stage])).toEqual([
      ['PAR/18', 'in_transit'], ['PO/01', 'in_transit'], ['PO/01', 'accepted']]);
    const once = parseCorreios({ ...fixture, eventos: [scan('PO', '01', 'Objeto postado', at('2 10:43:00'))] }, NUMBER);
    expect(once).toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted' }] });
  });

  it('reads the posting of an import Correios numbers, listed after its customs declaration, as transit', () => {
    const at = (time: string) => ({ date: `2026-01-0${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const declared = scan('PAR', '21', 'Informações enviadas para análise da autoridade aduaneira/órgãos anuentes', at('3 11:10:00'));
    const result = parseCorreios({ ...fixture, codObjeto: 'NN000000005BR', eventos: [scan('PO', '01', 'Objeto postado', at('4 16:03:00')), declared] }, 'NN000000005BR');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events!.map(({ provider_code: code, stage }) => [code, stage])).toEqual([['PO/01', 'in_transit'], ['PAR/21', 'registered']]);
    // A label issued before the posting leaves it the acceptance.
    const labelled = parseCorreios({ ...fixture, eventos: [scan('PO', '01', 'Objeto postado', at('4 16:03:00')), scan('FC', '82', 'Etiqueta emitida', at('3 09:00:00'))] }, NUMBER);
    expect(labelled).toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted' }, { stage: 'registered' }] });
  });

  it("reads the item collected from its sender as its acceptance, with the posting after it", () => {
    const at = (time: string) => ({ date: `2026-01-0${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const result = parseCorreios({ ...fixture, eventos: [
      scan('PO', '01', 'Objeto postado', at('4 11:52:00')),
      scan('CO', '01', 'Objeto coletado', at('4 10:37:00')),
      scan('FC', '82', 'Etiqueta emitida', at('3 17:05:00')),
    ] }, NUMBER);
    expect(result.events!.map(({ provider_code: code, stage }) => [code, stage])).toEqual([['PO/01', 'accepted'], ['CO/01', 'accepted'], ['FC/82', 'registered']]);
    expect(parseCorreios({ ...fixture, eventos: [scan('CO', '01', 'Objeto coletado', at('4 10:37:00'))] }, NUMBER))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'correios-br', providerCode: 'CO/01', description: 'Objeto coletado' })).toEqual({ kind: 'mapped', stage: 'accepted' });
  });

  it("reads the sender's request to suspend the delivery as an exception, after a failed attempt", () => {
    const at = (time: string) => ({ date: `2026-01-0${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const suspended = 'Solicitação de suspensão de entrega ao destinatário';
    const result = parseCorreios({ ...fixture, eventos: [
      scan('BLQ', '11', suspended, at('7 15:20:00')),
      scan('FC', '07', 'Objeto não entregue - carteiro não atendido', at('5 14:40:00')),
      scan('DO', '01', 'Objeto em transferência - por favor aguarde', at('5 06:10:00')),
    ] }, NUMBER);
    expect(result.events!.map(({ provider_code: code, stage }) => [code, stage]))
      .toEqual([['BLQ/11', 'exception'], ['FC/07', 'failed_attempt'], ['DO/01', 'in_transit']]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'correios-br', providerCode: 'BLQ/11', description: suspended })).toEqual({ kind: 'mapped', stage: 'exception' });
  });

  it('reads the information sent to customs ahead of an import as its declaration, and as customs once it is in Brazil', () => {
    const at = (time: string) => ({ date: `2026-01-${time}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const inBrazil = { unidade: { endereco: { cidade: 'Cidade Exemplo', uf: 'PR' } } };
    const declared = (time: string) => ({
      ...scan('PAR', '21', 'Informações enviadas para análise da autoridade aduaneira/órgãos anuentes', at(time)), ...inBrazil });
    const authorized = { ...scan('PAR', '07', 'Análise concluída - importação autorizada', at('03 18:00:00')), ...inBrazil };
    const posted = scan('PO', '01', 'Objeto postado', at('04 16:03:00'));
    const arrived = { ...scan('PAR', '16', 'Objeto recebido pelos Correios do Brasil', at('08 09:30:00')), ...inBrazil };
    const stages = (eventos: unknown[]) => {
      const result = parseCorreios({ ...fixture, codObjeto: 'NN000000005BR', eventos }, 'NN000000005BR');
      return [result.status, result.current_stage, result.events!.map(({ provider_code: code, stage }) => `${code} ${stage}`)];
    };
    // Its only row: the declaration, sent before Correios has the item.
    expect(stages([declared('03 11:10:00')])).toEqual(['pending', 'registered', ['PAR/21 registered']]);
    // Listed after the posting abroad, it is the item on its way.
    expect(stages([declared('05 11:10:00'), posted])).toEqual(['in_transit', 'in_transit', ['PAR/21 in_transit', 'PO/01 accepted']]);
    // The whole import: the declaration, its authorization, the posting at the airline abroad, the arrival in Brazil and a
    // second analysis there, which is customs.
    expect(stages([declared('09 10:00:00'), arrived, posted, authorized, declared('03 11:10:00')])).toEqual(['in_transit', 'customs', [
      'PAR/21 customs', 'PAR/16 in_transit', 'PO/01 in_transit', 'PAR/07 in_transit', 'PAR/21 registered']]);
  });

  it("reads the sending post's rows on its country's clock, which Correios labels with Brasília's zone", () => {
    const brasilia = (date: string) => ({ date: `${date}.000000`, timezone_type: 3, timezone: 'America/Sao_Paulo' });
    const inBrazil = { endereco: { cidade: 'Cidade Exemplo', uf: 'SP' } };
    const transfer = 'Objeto em transferência - por favor aguarde';
    // Its posting, office of exchange and dispatch to Brazil, a transfer without a Brazilian unit; then Brazil's rows,
    // whose transfers keep Brasília's clock with or without a unit.
    const rows = [
      { ...scan('RO', '01', transfer, brasilia('2026-11-14 10:00:00')), unidade: inBrazil },
      scan('RO', '01', transfer, brasilia('2026-11-13 18:00:00')),
      { ...scan('PAR', '16', 'Objeto recebido pelos Correios do Brasil', brasilia('2026-11-13 09:30:00')), unidade: inBrazil },
      scan('RO', '01', transfer, brasilia('2026-11-11 05:43:00')),
      scan('PAR', '18', 'Objeto recebido na unidade de exportação no país de origem', brasilia('2026-11-11 03:07:00')),
      scan('PO', '01', 'Objeto postado', brasilia('2026-11-10 21:00:00')),
    ];
    const overseasNumber = fixture.codObjeto.slice(0, -2) + 'CN';
    const posting = { ...scan('PO', '01', 'Objeto postado', brasilia('2026-11-10 10:00:00')), unidade: inBrazil };
    expect(parseCorreios({ ...fixture, codObjeto: overseasNumber, eventos: [posting] }, overseasNumber).events?.[0]?.time)
      .toBe('2026-11-10T10:00:00-03:00');
    const china = parseCorreios({ ...fixture, codObjeto: 'AA000000005CN', eventos: rows }, 'AA000000005CN');
    expect(china.events!.map(({ time, local_time, time_zone, time_zone_basis }) => [time, local_time, time_zone, time_zone_basis])).toEqual([
      ['2026-11-14T10:00:00-03:00', undefined, undefined, undefined],
      ['2026-11-13T18:00:00-03:00', undefined, undefined, undefined],
      ['2026-11-13T09:30:00-03:00', undefined, undefined, undefined],
      ['2026-11-11T05:43:00+08:00', '2026-11-11T05:43:00', 'Asia/Shanghai', 'place'],
      ['2026-11-11T03:07:00+08:00', '2026-11-11T03:07:00', 'Asia/Shanghai', 'place'],
      ['2026-11-10T21:00:00+08:00', '2026-11-10T21:00:00', 'Asia/Shanghai', 'place'],
    ]);
    // Before any row in Brazil, the dispatch is the sending post's too.
    const dispatched = parseCorreios({ ...fixture, codObjeto: 'AA000000005CN', eventos: rows.slice(3) }, 'AA000000005CN');
    expect(dispatched.events![0]).toMatchObject({ provider_code: 'RO/01', time: '2026-11-11T05:43:00+08:00', time_zone: 'Asia/Shanghai' });
    // So is a dispatch after customs began reviewing the recipient's answer at a Brazilian unit, before the item got there.
    // So is one after the import was authorized with its taxes due.
    for (const [type, wording] of [['12', 'Informações prestadas pelo cliente em análise'],
      ['17', 'Importação autorizada pela autoridade competente - aguardando pagamento']] as const) {
      const reviewed = parseCorreios({ ...fixture, codObjeto: 'AA000000005CN', eventos: [rows[3]!,
        { ...scan('PAR', type, wording, brasilia('2026-11-11 04:40:00')), unidade: inBrazil }, ...rows.slice(4)] }, 'AA000000005CN');
      expect(reviewed.events!.map(({ provider_code: code, time }) => [code, time])).toEqual([
        ['RO/01', '2026-11-11T05:43:00+08:00'], [`PAR/${type}`, '2026-11-11T04:40:00-03:00'], ['PAR/18', '2026-11-11T03:07:00+08:00'], ['PO/01', '2026-11-10T21:00:00+08:00'],
      ]);
      expect(reviewed.events![1]).toMatchObject({ stage: 'customs' });
    }
    // A country of several clocks gives its main clock, the sending post's own, never Brasília's after the shared
    // clock step; Brazil's own mail keeps the zone Correios states.
    for (const [number, zone, offset] of [['AA000000005US', 'America/New_York', '-05:00'], ['AA000000005PT', 'Europe/Lisbon', '+00:00']] as const) {
      const sent = dateLocalClocks('correios-br', parseCorreios({ ...fixture, codObjeto: number, eventos: rows }, number));
      expect(sent.events!.slice(3).map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]), number).toEqual([
        [`2026-11-11T05:43:00${offset}`, zone, 'carrier'], [`2026-11-11T03:07:00${offset}`, zone, 'carrier'], [`2026-11-10T21:00:00${offset}`, zone, 'carrier']]);
    }
    const brazil = parseCorreios({ ...fixture, eventos: rows }, NUMBER);
    expect(brazil.events!.map(event => event.time)).toEqual(['2026-11-14T10:00:00-03:00', '2026-11-13T18:00:00-03:00', '2026-11-13T09:30:00-03:00',
      '2026-11-11T05:43:00-03:00', '2026-11-11T03:07:00-03:00', '2026-11-10T21:00:00-03:00']);
  });

  it('reads the service and shows the delivery forecast only where the portal does', () => {
    const transit = { ...clone(), situacao: 'T', dtPrevista: '08/01/2026', tipoPostal: { sigla: 'AA', descricao: 'ETIQUETA EXEMPLO', categoria: 'SEDEX', tipo: 'N' } };
    transit.eventos = transit.eventos.slice(4);
    expect(parseCorreios(transit, NUMBER)).toMatchObject({ status: 'in_transit', expected_delivery: '2026-01-08', service_name: 'SEDEX' });
    for (const change of [{ atrasado: true }, { situacao: 'E' }, { dtPrevista: '' }, { dtPrevista: '31/02/2026' }, { dtPrevista: '2026-01-08' }]) {
      expect(parseCorreios({ ...transit, ...change }, NUMBER).expected_delivery).toBeNull();
    }
    const waiting = { ...transit, eventos: [scan('LDI', '02', 'Objeto aguardando retirada na Caixa Postal', null), ...transit.eventos] };
    expect(parseCorreios(waiting, NUMBER).expected_delivery).toBeNull();
    expect(parseCorreios(fixture, NUMBER)).not.toHaveProperty('service_name');
  });

  it('deduplicates projected scans and bounds text without promoting delivery-related failures', () => {
    const duplicate = clone();
    duplicate.eventos.push(structuredClone(duplicate.eventos[0]!));
    expect(parseCorreios(duplicate, NUMBER).events).toHaveLength(7);
    for (const kind of ['34', '47']) {
      const result = parseCorreios({ ...fixture, eventos: [scan('BDE', kind, 'x'.repeat(600), 'x'.repeat(100)), ...fixture.eventos] }, NUMBER);
      expect(result.status).toBe('exception');
      expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.description).toHaveLength(500);
      expect(result.events?.[0]!.provider_time_text).toHaveLength(64);
    }
  });

  it('never assigns an older delivery instant to a newer delivery with an unresolved clock', () => {
    const newest = scan('BDE', '01', 'Objeto entregue ao destinatário', { date: '2026-01-06 16:10:00.000000', timezone_type: 3, timezone: 'Invalid/Zone' });
    const result = parseCorreios({ ...fixture, eventos: [newest, ...fixture.eventos] }, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-06T16:10:00' });
    expect(result.delivered_at).toBeUndefined();
  });

  it('distinguishes explicit CAPTCHA rejection from unbound and period errors', () => {
    for (const erro of [true, 'true']) {
      const rejected = { erro, mensagem: 'Captcha inválido' };
      expect(isCorreiosCaptchaError(rejected)).toBe(true);
      expect(() => parseCorreios(rejected, NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
      for (const mensagem of ['Período inválido', 'Objeto não encontrado', 'Serviço indisponível']) {
        expect(() => parseCorreios({ erro, mensagem }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
      }
    }
    expect(isCorreiosCaptchaError({ mensagem: 'Captcha inválido' })).toBe(false);
    expect(isCorreiosCaptchaError({ erro: true, mensagem: 'captcha service unavailable' })).toBe(false);
  });
});

describe('Correios session and transport', () => {
  it('bootstraps cookies, submits one bounded query and keeps separate lookup sessions', async () => {
    const { tracker, calls, solveCaptcha } = portal();
    await tracker.fetch(NUMBER);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url.href).toBe(HOME);
    expect(calls[1]!.url.href).toBe(IMAGE);
    expect(calls[2]!.url.pathname).toBe('/app/resultado.php');
    expect(Object.fromEntries(calls[2]!.url.searchParams)).toEqual({ objeto: NUMBER, captcha: 'a1b2', mqs: 'S' });
    expect(solveCaptcha).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), expect.any(AbortSignal));
    expect(new Headers(calls[1]!.init?.headers).get('cookie')).toBe('PHPSESSID=synthetic-session');
    expect(new Headers(calls[2]!.init?.headers).get('referer')).toBe(HOME);
    // fetch-cookie uses manual fetches and honors the original redirect:error policy.
    expect(calls.every((call) => call.init?.cache === 'no-store' && call.init?.redirect === 'manual' && call.init?.signal instanceof AbortSignal)).toBe(true);
    await tracker.fetch(NUMBER);
    expect(new Headers(calls[3]!.init?.headers).get('cookie')).toBeNull();
    expect(calls).toHaveLength(6);
  });

  it('retries only one fresh image after an explicit rejection, not arbitrary errors or schema mismatch', async () => {
    const { tracker, fetcher, calls } = portal();
    vi.mocked(fetcher).mockImplementationOnce(async () => new Response('portal'))
      .mockImplementationOnce(async () => image())
      .mockImplementationOnce(async () => json({ erro: 'true', mensagem: 'Captcha inválido' }));
    expect((await tracker.fetch(NUMBER)).status).toBe('delivered');
    expect(calls.map((call) => call.url.pathname)).toEqual(['/core/securimage/securimage_show.php', '/app/resultado.php']);
    expect(fetcher).toHaveBeenCalledTimes(5);
    for (const payload of [{ erro: true, mensagem: 'Período inválido' }, { ...fixture, codObjeto: 'BB000000005BR' }]) {
      const probe = portal(payload);
      await expect(probe.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: payload.erro ? 'indeterminate' : 'schema' });
      expect(probe.calls).toHaveLength(3);
    }
    const exhausted = portal({ erro: true, mensagem: 'Captcha inválido' });
    await expect(exhausted.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(exhausted.calls).toHaveLength(5);
  });

  it('records a bound absence and preserves other Correios error kinds', async () => {
    const missing = portal({ erro: true, mensagem: 'Objeto não encontrado.' });
    await expect(missing.tracker.fetch(NUMBER)).rejects.toMatchObject({
      kind: 'not_found', message: 'Correios: Objeto não encontrado.',
    });
    const unknown = 'Não localizamos informações para o código informado. Verifique se o código foi digitado corretamente. '
      + 'Se o objeto foi postado recentemente, as informações podem estar em processamento e ficarão disponíveis em breve.';
    const unlisted = portal({ erro: true, mensagem: unknown });
    await expect(unlisted.tracker.fetch(NUMBER)).rejects.toMatchObject({
      kind: 'not_found', message: expect.stringMatching(/^Correios: Não localizamos informações para o código informado\./),
    });
    const elsewhere = portal({ erro: true, codObjeto: 'different-object', mensagem: unknown });
    await expect(elsewhere.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const other = portal({ erro: 'true', mensagem: `Período inválido: ${NUMBER}` }, recorder);
    await expect(other.tracker.fetch(NUMBER)).rejects.toMatchObject({
      kind: 'indeterminate', message: 'Correios: Período inválido: [redacted]',
    });
    expect(recorder.step).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      outcome: 'indeterminate',
      error: expect.objectContaining({ message: 'Correios: Período inválido: [redacted]' }),
    }));
    const mismatch = portal({ erro: true, codObjeto: 'different-object', mensagem: 'Objeto não encontrado.' });
    await expect(mismatch.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('bounds unreadable OCR retries, image bytes, content type and invalid JSON', async () => {
    const unreadable = portal();
    unreadable.solveCaptcha.mockResolvedValue('ABC?');
    await expect(unreadable.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(unreadable.calls).toHaveLength(3);
    expect(unreadable.calls.some((call) => call.url.pathname === '/app/resultado.php')).toBe(false);
    for (const reply of [new Response('html', { headers: { 'Content-Type': 'text/html' } }),
      new Response(new Uint8Array(100_001), { headers: { 'Content-Type': 'image/png' } })]) {
      const p = portal();
      vi.mocked(p.fetcher).mockImplementationOnce(async () => new Response('portal')).mockImplementationOnce(async () => reply);
      await expect(p.tracker.fetch(NUMBER)).rejects.toBeInstanceOf(Error);
      expect(p.solveCaptcha).not.toHaveBeenCalled();
      expect(p.fetcher).toHaveBeenCalledTimes(2);
    }
    const p = portal();
    vi.mocked(p.fetcher).mockImplementationOnce(async () => new Response('portal')).mockImplementationOnce(async () => image()).mockImplementationOnce(async () => new Response('<html>changed</html>'));
    await expect(p.tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    expect(p.fetcher).toHaveBeenCalledTimes(3);
  });

  it('reports the portal behind Turnstile as a challenge before reading any CAPTCHA', async () => {
    const fetcher = vi.fn(async () => new Response('<form id="form-rastreamento" method="post"><div id="captcha" class="cf-turnstile"></div></form>')) as unknown as typeof fetch;
    await expect(new CorreiosTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', message: 'Correios requires a Turnstile browser check' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('asks the browser service for the reply its Turnstile search binds to the number, after a challenge only', async () => {
    const API = 'https://rastreamento.correios.com.br/app/resultado.php';
    const turnstile = () => vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    const browser = (...captured: Partial<TrawlCapturedResponse>[]) => ({ scrape: vi.fn(async () => ({ statusCode: 200,
      capturedResponses: captured.map((row) => ({ url: API, status: 200, headers: {}, body: JSON.stringify(fixture), truncated: false,
        base64Encoded: false, error: null, trackingNumberSubmitted: NUMBER, ...row })) })) });
    const answered = browser({});
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const result = await new CorreiosTracker({ fetcher: turnstile(), trawl: answered as unknown as TrawlClient, recorder }).fetch(NUMBER);
    expect(result.status).toBe('delivered');
    expect(recorder.step.mock.calls.map(([step]) => [step.step, step.outcome])).toEqual([['direct', 'challenge'], ['trawl', 'ok']]);
    expect(recorder.lookup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ carrier: 'correios-br',
      finalStep: 'trawl', outcome: 'ok', errorType: null, attempts: 2 }));
    expect(answered.scrape).toHaveBeenCalledWith(expect.objectContaining({ url: `${HOME}?objetos=${NUMBER}`, captureResponses: [API], skipHttp: true }),
      expect.objectContaining({ provider: 'Correios', requireSolved: false }));
    for (const [captured, kind] of [[[], 'challenge'], [[{ trackingNumberSubmitted: 'BB000000005BR' }], 'challenge'],
      [[{ status: 403, body: null }], 'challenge'], [[{ status: 429, body: null }], 'rate_limited'], [[{ truncated: true }], 'transport'],
      [[{ body: '{"erro":true,"mensagem":"Objeto não encontrado"}' }], 'not_found'], [[{ body: '<html>' }], 'schema']] as const) {
      const trawl = browser(...captured);
      await expect(new CorreiosTracker({ fetcher: turnstile(), trawl: trawl as unknown as TrawlClient }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(trawl.scrape).toHaveBeenCalledTimes(1);
    }
    // A refusal that is not Turnstile's is not the browser's to retry.
    const unused = browser({});
    const throttled = vi.fn(async () => new Response('busy', { status: 429 })) as unknown as typeof fetch;
    await expect(new CorreiosTracker({ fetcher: throttled, trawl: unused as unknown as TrawlClient }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(unused.scrape).not.toHaveBeenCalled();
  });

  it('leaves the tracker for a while after it refused Turnstile\'s token three times in a row', async () => {
    const turnstile = vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    const trawl = { endpoint: new URL('https://browser.example.test/correios-refused'), scrape: vi.fn(async () => ({ statusCode: 200, capturedResponses: [] })) };
    const tracker = new CorreiosTracker({ fetcher: turnstile, trawl: trawl as unknown as TrawlClient });
    for (let lookup = 0; lookup < 5; lookup += 1) await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(trawl.scrape).toHaveBeenCalledTimes(3);
  });

  it('reads the browser service giving up on a page that never loaded as transport, and a read out of time as the budget', async () => {
    const turnstile = vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    let services = 0;
    const service = (error: string, timing: Record<string, unknown>) => {
      const fetcher = vi.fn(async () => new Response(JSON.stringify({ error, timings: [{ tier: 3, status: 'error', durationMs: 2953, ...timing }] }),
        { status: 500, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
      return new TrawlClient(`https://browser.example.test/gave-up-${services += 1}`, fetcher);
    };
    for (const [trawl, failed] of [
      [service('Max tier reached without success', { reason: 'Correios browser retrieval failed' }),
        { kind: 'transport', message: 'The browser service could not open the Correios tracker' }],
      [service('Scrape deadline exceeded', { reason: 'Scrape deadline exceeded' }), { kind: 'budget' }],
      [service('Max tier reached without success', { reason: 'Correios browser budget exhausted' }), { kind: 'budget' }],
      // A page that answered keeps its own failure.
      [service('Max tier reached without success', { statusCode: 502, reason: 'Bad gateway' }), { kind: 'indeterminate', status: 500 }],
    ] as const) {
      await expect(new CorreiosTracker({ fetcher: turnstile, trawl }).fetch(NUMBER)).rejects.toMatchObject(failed);
    }
  });

  it('reads again once the service has a live browser free, when the helper\'s browser closed under the read', async () => {
    const API = 'https://rastreamento.correios.com.br/app/resultado.php';
    const turnstile = vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    // The helper's reason for a closed browser (`correiosFailureReason`).
    const closed = () => json({ error: 'Max tier reached without success', timings: [{ tier: 3, status: 'error', durationMs: 1200,
      reason: 'Correios browser retrieval failed: Target page, context or browser has been closed' }] }, 500);
    const answered = () => json({ tier: 3, statusCode: 200, html: '', cookies: [], capturedResponses: [{ url: API, status: 200, headers: {},
      body: JSON.stringify(fixture), truncated: false, base64Encoded: false, error: null, trackingNumberSubmitted: NUMBER }] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(closed())
      .mockResolvedValueOnce(json({ status: 'ok', pool: { live: 1, available: 1 } })).mockResolvedValueOnce(answered());
    const trawl = new TrawlClient('https://browser.example.test/closed', fetcher);
    await expect(new CorreiosTracker({ fetcher: turnstile, trawl }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/closed/scrape', '/closed/health', '/closed/scrape']);
    // Without a live browser free, the read fails as the service that could not open the tracker.
    const busy = vi.fn<typeof fetch>().mockResolvedValueOnce(closed())
      .mockResolvedValueOnce(json({ status: 'ok', pool: { live: 1, available: 0 } }));
    await expect(new CorreiosTracker({ fetcher: turnstile, trawl: new TrawlClient('https://browser.example.test/busy', busy) }).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends Correios a burst of six browser reads at most, and nine in ten minutes from one browser service', async () => {
    const API = 'https://rastreamento.correios.com.br/app/resultado.php';
    const browser = (service: string) => ({ endpoint: new URL(`https://browser.example.test/${service}`), scrape: vi.fn(async () => ({ statusCode: 200,
      capturedResponses: [{ url: API, status: 200, headers: {}, body: JSON.stringify(fixture), truncated: false, base64Encoded: false, error: null,
        trackingNumberSubmitted: NUMBER }] })) });
    const turnstile = vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    const paced = browser('paced'), other = browser('other');
    const tracker = (trawl: typeof paced) => new CorreiosTracker({ fetcher: turnstile, trawl: trawl as unknown as TrawlClient });
    const refused = async (retryAfterMs: number) => {
      const sent = paced.scrape.mock.calls.length;
      await expect(tracker(paced).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced', retryAfterMs });
      expect(paced.scrape).toHaveBeenCalledTimes(sent);
    };
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      for (let read = 0; read < CORREIOS_BURST_READS; read += 1) await tracker(paced).fetch(NUMBER);
      // The next read would wait over a minute: it fails as our own pacing and sends nothing.
      await refused(CORREIOS_BURST_WINDOW_MS);
      // Another browser service is another address.
      await tracker(other).fetch(NUMBER);
      expect(other.scrape).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(start + CORREIOS_BURST_WINDOW_MS);
      for (let read = CORREIOS_BURST_READS; read < CORREIOS_BROWSER_READS; read += 1) await tracker(paced).fetch(NUMBER);
      // The ten minutes are full, though the burst is not.
      await refused(CORREIOS_BROWSER_WINDOW_MS - CORREIOS_BURST_WINDOW_MS);
      clock.mockReturnValue(start + CORREIOS_BROWSER_WINDOW_MS);
      await tracker(paced).fetch(NUMBER);
    } finally { clock.mockRestore(); }
    expect(paced.scrape).toHaveBeenCalledTimes(CORREIOS_BROWSER_READS + 1);
  });

  it('opens the tracker through the second address when the service\'s own has no turn free, with a window of its own', async () => {
    const API = 'https://rastreamento.correios.com.br/app/resultado.php';
    const trawl = { endpoint: new URL('https://browser.example.test/routed'), scrape: vi.fn<(request: { proxy?: string }) => Promise<unknown>>(async () => ({ statusCode: 200,
      capturedResponses: [{ url: API, status: 200, headers: {}, body: JSON.stringify(fixture), truncated: false, base64Encoded: false, error: null,
        trackingNumberSubmitted: NUMBER }] })) };
    const turnstile = vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    const proxy = 'http://user:secret@proxy.example.test:8080';
    const tracker = new CorreiosTracker({ fetcher: turnstile, trawl: trawl as unknown as TrawlClient, browserProxy: proxy });
    const proxies = () => trawl.scrape.mock.calls.map(([request]) => request.proxy ?? null);
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      // One burst after another: the two addresses share its cap, so the second adds none to a burst.
      for (let read = 0; read < 2 * CORREIOS_BROWSER_READS; read += 1) {
        clock.mockReturnValue(start + Math.floor(read / CORREIOS_BURST_READS) * CORREIOS_BURST_WINDOW_MS);
        await tracker.fetch(NUMBER);
        if (read === CORREIOS_BURST_READS - 1) {
          await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ reason: 'self_paced', retryAfterMs: CORREIOS_BURST_WINDOW_MS });
        }
      }
      expect(proxies()).toEqual([...Array<null>(CORREIOS_BROWSER_READS).fill(null), ...Array<string>(CORREIOS_BROWSER_READS).fill(proxy)]);
      // With both windows full, the read fails as our own pacing and sends nothing.
      clock.mockReturnValue(start + 3 * CORREIOS_BURST_WINDOW_MS);
      await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
      expect(trawl.scrape).toHaveBeenCalledTimes(2 * CORREIOS_BROWSER_READS);
      // The service's own address goes first again once its window frees up.
      clock.mockReturnValue(start + CORREIOS_BROWSER_WINDOW_MS);
      await tracker.fetch(NUMBER);
    } finally { clock.mockRestore(); }
    expect(proxies().at(-1)).toBeNull();
  });

  it('goes straight to the browser for a while after Turnstile refused the direct read, and not after a misread CAPTCHA', async () => {
    const API = 'https://rastreamento.correios.com.br/app/resultado.php';
    const browser = (service: string) => ({ endpoint: new URL(`https://browser.example.test/${service}`), scrape: vi.fn(async () => ({ statusCode: 200,
      capturedResponses: [{ url: API, status: 200, headers: {}, body: JSON.stringify(fixture), truncated: false, base64Encoded: false, error: null,
        trackingNumberSubmitted: NUMBER }] })) }) as unknown as TrawlClient;
    const turnstile = vi.fn(async () => new Response('<div id="captcha" class="cf-turnstile"></div>')) as unknown as typeof fetch;
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const trawl = browser('turnstile');
    const tracker = () => new CorreiosTracker({ fetcher: turnstile, trawl, recorder });
    await tracker().fetch(NUMBER);
    await tracker().fetch(NUMBER);
    expect(turnstile).toHaveBeenCalledTimes(1);
    expect(recorder.step.mock.calls.map(([step]) => step.step)).toEqual(['direct', 'trawl', 'trawl']);
    // Without a browser service there is nowhere else to go: the portal is asked each time.
    await expect(new CorreiosTracker({ fetcher: turnstile }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(turnstile).toHaveBeenCalledTimes(2);
    // Once the rest is over, the portal is asked again.
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + DIRECT_REST_MS + 1);
    try { await tracker().fetch(NUMBER); } finally { later.mockRestore(); }
    expect(turnstile).toHaveBeenCalledTimes(3);
    // A text CAPTCHA the OCR misread is the direct path working: it starts no rest.
    const p = portal();
    const unread = new CorreiosTracker({ fetcher: p.fetcher, solveCaptcha: vi.fn(async () => '?'), trawl: browser('misread') });
    await unread.fetch(NUMBER);
    await unread.fetch(NUMBER);
    expect(p.calls.filter(({ url }) => url.href === HOME)).toHaveLength(2);
  });

  it('keeps endpoint absence inconclusive and preserves challenge, throttle and network errors', async () => {
    for (const [status, kind] of [[404, 'indeterminate'], [410, 'indeterminate'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const) {
      const fetcher = vi.fn(async () => new Response('unavailable', { status })) as unknown as typeof fetch;
      await expect(new CorreiosTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const fetcher = vi.fn(async () => { throw new Error('Network failure'); }) as unknown as typeof fetch;
    await expect(new CorreiosTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('preserves cancellation before requests, through HTTP and during OCR without a later query', async () => {
    const pre = portal();
    await expect(pre.tracker.fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    expect(pre.fetcher).not.toHaveBeenCalled();
    await expect(pre.tracker.fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(pre.fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    const fetcher = vi.fn(async (_url, init) => {
      init?.signal?.throwIfAborted();
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }));
      return new Response('unused');
    }) as unknown as typeof fetch;
    const interrupted = new CorreiosTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal });
    controller.abort();
    await expect(interrupted).rejects.toMatchObject({ kind: 'transport' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const p = portal();
    // Cancel once OCR has started, so a slow machine cannot spend a short budget before the solver runs.
    const duringOcr = new AbortController();
    const solver = vi.fn(async (_bytes: Uint8Array, signal: AbortSignal): Promise<string> => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      duringOcr.abort();
    }));
    const result = new CorreiosTracker({ fetcher: p.fetcher, solveCaptcha: solver }).fetch(NUMBER, { signal: duringOcr.signal });
    await expect(result).rejects.toBeInstanceOf(Error);
    expect(solver).toHaveBeenCalledTimes(1);
    expect(p.calls).toHaveLength(2);
    expect(p.calls.some((call) => call.url.pathname === '/app/resultado.php')).toBe(false);
  });
});

it('exposes stable diagnostic kinds without treating bad clocks as negatives', () => {
  try { parseCorreios({ erro: true, mensagem: 'Período inválido' }, NUMBER); }
  catch (error) { expect(carrierErrorKind(error)).toBe('indeterminate'); }
});
