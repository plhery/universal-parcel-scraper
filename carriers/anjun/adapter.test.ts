import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, ANJUN_API, ANJUN_EXPRESS_API, ANJUN_EXPRESS_PAGE, anjunClock, anjunToken, AnjunTracker } from './adapter.js';
import { anjunWording, normalizeAnjunNumber, parseAnjun, parseAnjunExpress } from './parser.js';
import { anjunStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';

const DELIVERED = 'AJ260301000000101';
const IN_TRANSIT = 'AJ260514000000201';
const UNKNOWN = 'AJ260101000000001';
// A parcel Anjun Express carries within Brazil, which the tracker does not know.
const DOMESTIC = 'AJ260509000000301';
// A Correios number of the kind Anjun's tracker also answers for.
const CORREIOS = 'NC000000000BR';

type Row = Record<string, unknown>;
type Reply = Row & { data: Row[]; extra: Row };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (rows: Row[], reply: Reply) => void) => {
  const body = fixture(name);
  change(body.data, body);
  return body;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
// The tracker's lookup answers `tracker`; Anjun Express's answers `express`, a number it has no scans for unless given.
const routed = (tracker: () => Response, express: () => Response = () => reply(fixture('express-unknown'))) =>
  vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(ANJUN_EXPRESS_API) ? express() : tracker()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The page the SafeLine firewall in front of the service serves a client it blocks.
const SAFELINE = '<!DOCTYPE html><html><head><title>访问已被拦截</title></head><body><div>Protected by SafeLine</div></body></html>';

describe('Anjun HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number once, with a fresh token, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const tracker = new AnjunTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0', now: () => Date.UTC(2026, 4, 21, 16, 30, 5) });
    await expect(tracker.fetch(' aj2605 1400 0000 201 ', { budgetMs: 1000.5 })).resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${ANJUN_API}?trackNo=${IN_TRANSIT}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'SyntheticHost/1.0' } });
    // A 1024-bit RSA block in base64.
    expect((init!.headers as Record<string, string>).token).toMatch(/^[A-Za-z0-9+/]{171}=$/);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'anjun', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('encrypts the time in Beijing afresh for every token', () => {
    expect(anjunClock(Date.UTC(2026, 4, 21, 16, 30, 5))).toBe('2026-05-22 00:30:05');
    expect(anjunClock(Date.UTC(2026, 11, 31, 15, 59, 59))).toBe('2026-12-31 23:59:59');
    // Random padding makes each token differ, even for the same second.
    expect(anjunToken(0)).not.toBe(anjunToken(0));
    expect(Buffer.from(anjunToken(), 'base64')).toHaveLength(128);
  });

  it('keeps each scan’s wall clock and stages it by its code', () => {
    const result = parseAnjun(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: 'Entrada no armazém alfândegado de TFK', last_update: '2026-05-21T09:14:27-03:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage ?? null, event.location ?? null])).toEqual([
      ['2026-05-21T09:14:27', 'TFK _has_ been_ scanned', 'customs', null],
      ['2026-05-21T06:02:00', 'custody_receipt', 'in_transit', null],
      ['2026-05-20T23:48:00', 'arrival_at_destination_airport', 'in_transit', 'BR'],
      ['2026-05-19T04:15:00', 'air_take_off', 'in_transit', 'Sample Port'],
      ['2026-05-18T14:22:11', 'arrived_at_airline', 'in_transit', 'Sample Port'],
      ['2026-05-18T09:00:00', 'leave_orgin_place', 'in_transit', 'Sample Origin'],
      ['2026-05-16T17:45:02', 'leave_warehouse', 'in_transit', 'Sample Origin'],
      ['2026-05-15T23:55:57', 'arrive_at_warehouse', 'accepted', 'Sample Origin'],
    ]);
    // The clearance the history ends in is on Brazil's clock; the scans before it keep their wall clocks.
    expect(result.events!.map((event) => event.time ?? null)).toEqual(['2026-05-21T09:14:27-03:00', '2026-05-21T06:02:00-03:00',
      null, null, null, null, null, null]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(result).not.toHaveProperty('destination_country');
  });

  it('dates the tracker\'s scans in Brazil on Brasília\'s clock, not on Anjun\'s in China or the state\'s', () => {
    // Dated on Shanghai's clock, the courier terminal's receipt came before the flight's arrival in Brazil.
    const dated = (change: (rows: Row[], body: Reply) => void = () => {}) => dateLocalClocks('anjun', parseAnjun(changed('in-transit', change), IN_TRANSIT))
      .events!.map((event) => [event.provider_code, event.time ?? null, event.time_zone_basis ?? null]);
    expect(dated().slice(0, 3)).toEqual([
      ['TFK _has_ been_ scanned', '2026-05-21T09:14:27-03:00', 'carrier'],
      ['custody_receipt', '2026-05-21T06:02:00-03:00', 'carrier'],
      ['arrival_at_destination_airport', '2026-05-20T23:48:00-03:00', 'place'],
    ]);
    expect(dated().at(-1)).toEqual(['arrive_at_warehouse', '2026-05-15T23:55:57+08:00', 'carrier']);
    // A history of the clearance alone too.
    expect(dated((rows, body) => { body.data = rows.slice(0, 2); })).toEqual([
      ['TFK _has_ been_ scanned', '2026-05-21T09:14:27-03:00', 'carrier'], ['custody_receipt', '2026-05-21T06:02:00-03:00', 'carrier']]);
    // Not a line to another country, nor clearance worded otherwise.
    expect(parseAnjun(changed('in-transit', (_rows, body) => { body.extra.countryCode = 'MX'; }), IN_TRANSIT).events![0]).not.toHaveProperty('time');
    expect(dated((rows) => { rows[0]!.status = 'Customs scan'; })[0]).toEqual(['TFK _has_ been_ scanned', '2026-05-21T09:14:27+08:00', 'carrier']);
    // A scan in a state an hour behind São Paulo is on São Paulo's clock: it reaches the tracker before its time on the state's.
    const later = (address: string) => parseAnjun(changed('in-transit', (rows) => {
      rows.unshift({ ...rows[0], date: '2026-05-22 10:00:00', stateCode: 'Delivery_point_reception', status: 'Objeto chegou ao ponto de entrega', address });
    }), IN_TRANSIT);
    expect(dateLocalClocks('anjun', later('Sample Town / AM')).events!.slice(0, 3).map((event) => [event.time, event.time_zone, event.time_zone_basis]))
      .toEqual([['2026-05-22T10:00:00-03:00', 'America/Sao_Paulo', 'carrier'], ['2026-05-21T09:14:27-03:00', 'America/Sao_Paulo', 'carrier'],
        ['2026-05-21T06:02:00-03:00', 'America/Sao_Paulo', 'carrier']]);
    expect(later('Sample Town / AM')).toMatchObject({ last_update: '2026-05-22T10:00:00-03:00', current_stage: 'in_transit' });
    // Two letters that name no Brazilian state, a place after a street and a scan placed nowhere keep their wall clocks.
    for (const address of ['Sample Town / XX', 'Rua Sample 100, Sample Town / AM', '']) {
      expect(later(address).events![0], address).not.toHaveProperty('time');
    }
  });

  it('dates a scan at the offset its details state', () => {
    const stated = (extraData: unknown, change: Partial<Row> = {}) => {
      const { time, time_zone, time_zone_basis } = parseAnjun(changed('in-transit', (rows, body) => {
        body.data = [{ ...rows[0]!, status: 'Scan without a known clock', stateCode: 'sample_code', address: '', extraData, ...change }];
      }), IN_TRANSIT).events![0]!;
      return [time, time_zone, time_zone_basis];
    };
    const brasilia = ['2026-05-21T09:14:27-03:00', 'America/Sao_Paulo', 'carrier'];
    expect(stated({ srcOffset: -10800, dateInSourceZone: 1 })).toEqual(brasilia);
    expect(stated({ srcOffset: 28800, dateInSourceZone: 1 })).toEqual(['2026-05-21T09:14:27+08:00', undefined, undefined]);
    // A stated offset stands over the clock the adapter reads scans in Brazil on.
    expect(stated({ srcOffset: -14400, dateInSourceZone: 1 }, { address: 'Sample Town / AM' })).toEqual(['2026-05-21T09:14:27-04:00', undefined, undefined]);
    // Digits that are not on the stated clock, and an offset no clock keeps, say nothing.
    for (const extra of [{ srcOffset: 28800, dateInSourceZone: 0 }, { srcOffset: 28800 }, { srcOffset: 100, dateInSourceZone: 1 }, { srcOffset: '28800', dateInSourceZone: 1 }]) {
      expect(stated(extra)).toEqual([undefined, undefined, undefined]);
    }
  });

  it('keeps the delivery with who took the parcel, without the proof of delivery, customer service\'s contacts or the repeated scan', () => {
    const result = parseAnjun(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'O pacote foi assinado. Recebido por Sample Person', signed_by: 'Sample Person', courier_name: 'Sample Courier', last_update: '2026-03-14T15:42:10-03:00' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events).toHaveLength(20);
    expect(result.events!.slice(0, 5).map((event) => [event.provider_code, event.stage, event.description])).toEqual([
      ['delivered', 'delivered', 'O pacote foi assinado. Recebido por Sample Person'],
      ['to_be_delivered', 'out_for_delivery', 'Objeto saiu para entrega ao destinatário. É preciso ter alguém no endereço.'],
      ['delivery_failed', 'failed_attempt', 'A entrega falhou: Cliente ausente'],
      ['to_be_delivered', 'out_for_delivery', 'Objeto saiu para entrega ao destinatário'],
      ['Delivery_point_reception', 'in_transit', 'Objeto chegou ao ponto de entrega'],
    ]);
    expect(result.events!.filter((event) => event.provider_code === 'TRANSIT_WAREHOUSE_SENT')).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/example\.com|0000-0000|latitude|-50|Exemplo|SPXD000|00000000/);
    expect(viewerText(result)).not.toMatch(/Sample (?:Courier|Person)/);
  });

  it('names who took the parcel only while it stands delivered', () => {
    const after = (stateCode: string, status: string) => parseAnjun(changed('delivered', (rows) => {
      rows.unshift({ ...rows[0]!, stateCode, status, remark: null, date: '2026-03-15 10:00:00', operateUserName: null });
    }), DELIVERED);
    for (const [code, status, stage] of [['to_be_delivered', 'Objeto saiu para entrega ao destinatário', 'out_for_delivery'],
      ['delivery_failed', 'A entrega falhou', 'failed_attempt']] as const) {
      const moved = after(code, status);
      expect(moved.current_stage).toBe(stage);
      expect(moved).not.toHaveProperty('signed_by');
    }
  });

  it('names the courier of the newest round, not the one who collected the parcel from its sender', () => {
    const named = (names: Record<number, unknown>) => parseAnjun(changed('delivered', (rows) => {
      rows.forEach((row, index) => { row.operateUserName = names[index] ?? null; });
    }), DELIVERED).courier_name;
    expect(named({ 1: 'Second Courier', 3: 'First Courier' })).toBe('Second Courier');
    expect(named({ 4: 'Station Worker' })).toBeUndefined();
    for (const code of ['BR000123', '', 7]) expect(named({ 0: code }), String(code)).toBeUndefined();
    expect(parseAnjunExpress(fixture('express-in-transit'), DOMESTIC)).not.toHaveProperty('courier_name');
    const round = parseAnjunExpress(changed('express-in-transit', (rows) => {
      const [row] = (rows[0] as { nodeDataList: Row[] }).nodeDataList;
      Object.assign(row!, { statusCode: 'to_be_delivered', status: 'Objeto saiu para entrega ao destinatário', operateUserName: 'Sample Driver' });
    }), DOMESTIC);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Sample Driver' });
  });

  it('adds the detail the page shows beside a line and the destination country, and keeps the recipient’s address', () => {
    const result = parseAnjun(changed('delivered', (rows, body) => {
      rows[2]!.extraData = { problemType: 'Endereço incorreto', statusDetail: 'Nova tentativa amanhã',
        logradouro: 'Rua Sample', numero: '000', bairro: 'Sample District' };
      body.extra.countryCode = 'br';
    }), DELIVERED);
    expect(result.events![2]).toMatchObject({ description: 'A entrega falhou: Endereço incorreto, Nova tentativa amanhã' });
    expect(result.events![2]).toMatchObject({ stage: 'failed_attempt' });
    const misrouted = parseAnjun(changed('delivered', (rows) => { rows[2]!.extraData = { problemType: 'Pacote não pertence à Base' }; }), DELIVERED);
    expect(misrouted.events![2]).toMatchObject({ description: 'A entrega falhou: Pacote não pertence à Base', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ destination_country: 'BR', receiver_address: 'Rua Sample, 000, Sample District' });
    expect(misrouted).not.toHaveProperty('receiver_address');
    // A country the page could show that is not a code is left out.
    expect(parseAnjun(changed('in-transit', (_rows, body) => { body.extra.countryCode = 'Brasil'; }), IN_TRANSIT))
      .not.toHaveProperty('destination_country');
  });

  it('reads a history listed oldest first newest first, as the page shows it', () => {
    const result = parseAnjun(changed('in-transit', (rows) => { rows.reverse(); }), IN_TRANSIT);
    expect(result).toMatchObject({ last_update: '2026-05-21T09:14:27-03:00', current_stage: 'customs' });
    expect(result.events!.at(-1)).toMatchObject({ provider_code: 'arrive_at_warehouse' });
  });

  it('stages a code the map does not know by its wording, and leaves an unclear one without a stage', () => {
    const worded = parseAnjun(changed('in-transit', (rows) => {
      Object.assign(rows[0]!, { stateCode: 'synthetic_code', status: 'Objeto entregue ao destinatário' });
    }), IN_TRANSIT);
    expect(worded.events![0]).toMatchObject({ provider_code: 'synthetic_code', stage: 'delivered', stage_source: 'wording:language' });
    const unclear = parseAnjun(changed('in-transit', (rows) => {
      Object.assign(rows[0]!, { stateCode: 'synthetic_code', status: 'Synthetic note' });
    }), IN_TRANSIT);
    expect(unclear.events![0]).not.toHaveProperty('stage');
    expect(unclear).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Synthetic note' });
    // A scan without a code is staged by its wording alone.
    const bare = parseAnjun(changed('in-transit', (rows) => { rows[0]!.stateCode = null; }), IN_TRANSIT);
    expect(bare.events![0]).not.toHaveProperty('provider_code');
  });

  it('keeps a note with its phone numbers, and takes e-mail addresses and customer service\'s sentences out of the wording', () => {
    expect(anjunWording('A entrega falhou', ['Cliente ausente'], '')).toBe('A entrega falhou: Cliente ausente');
    expect(anjunWording('Objeto saiu para entrega', [], 'Aguarde em casa. Ligue para +55 (00) 00000-0000.'))
      .toBe('Objeto saiu para entrega. Aguarde em casa. Ligue para +55 (00) 00000-0000.');
    for (const contact of ['Dúvidas: sac@example.com', 'Dúvidas: 0000 000 0000', 'Ligue para o SAC 0000 000 0000']) {
      expect(anjunWording('Objeto saiu para entrega', [], contact), contact).toBe('Objeto saiu para entrega');
    }
    expect(anjunWording('A entrega falhou', ['Ligar 0000 000 0000'], '')).toBe('A entrega falhou: Ligar 0000 000 0000');
    expect(anjunWording('O pacote foi assinado', [], 'Recebido por Sample Person')).toBe('O pacote foi assinado. Recebido por Sample Person');
    expect(anjunWording('Nova data', [], 'Entrega prevista 2026-05-20.')).toBe('Nova data. Entrega prevista 2026-05-20.');
    expect(anjunWording('', ['Cliente ausente'], '')).toBe('Cliente ausente');
    expect(anjunWording('', [], '<p>Sample note</p>')).toBe('Sample note');
    expect(anjunWording('Linha.', ['', 'Linha'], '')).toBe('Linha.: Linha');
  });

  it('keeps a delivery\'s note that names nobody, without a signer', () => {
    const result = parseAnjun(changed('delivered', (rows) => { rows[0]!.remark = 'Deixado na portaria'; }), DELIVERED);
    expect(result.events![0]).toMatchObject({ description: 'O pacote foi assinado. Deixado na portaria', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result).not.toHaveProperty('signed_by');
  });

  it('tells a number it does not know from one it lists without a scan yet', () => {
    const unknown = fixture('not-found') as Record<string, unknown>;
    expect(unknown).toMatchObject({ code: 500, msg: '未找到单号' });
    expect(() => parseAnjun(unknown, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found', name: 'NotFoundError' }));
    expect(() => parseAnjun({ ...unknown, msg: '无此单号轨迹信息!' }, UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads another failure as inconclusive and a history without scans as no history', () => {
    expect(() => parseAnjun(fixture('service-error'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAnjun({ ...fixture('not-found'), code: 401 }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAnjun(changed('delivered', (rows) => { rows.length = 0; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('counts a history only when it echoes the number asked', () => {
    expect(() => parseAnjun(fixture('in-transit'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Anjun answered for another shipment' }));
    expect(parseAnjun(changed('in-transit', (_rows, body) => { body.extra.trackNo = IN_TRANSIT.toLowerCase(); }), IN_TRANSIT).events)
      .toHaveLength(8);
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (_rows: Row[], body: Reply) => { body.code = '200'; },
      (_rows: Row[], body: Reply) => { delete (body as Row).extra; },
      (_rows: Row[], body: Reply) => { body.extra.trackNo = 7; },
      (_rows: Row[], body: Reply) => { body.data = 'scans' as never; },
      (rows: Row[]) => { rows.push(...Array.from({ length: 500 }, () => rows[0]!)); },
      (rows: Row[]) => { rows[0] = 'scan' as never; },
      (rows: Row[]) => { rows[0]!.date = '21/05/2026 09:14'; },
      (rows: Row[]) => { rows[0]!.date = '2026-05-21 24:00:00'; },
      (rows: Row[]) => { rows[0]!.date = '2026-02-30 09:14:27'; },
      (rows: Row[]) => { delete rows[0]!.date; },
      (rows: Row[]) => { rows[0]!.status = ['Entrada']; },
      (rows: Row[]) => { rows[0]!.status = ''; },
      (rows: Row[]) => { rows[0]!.extraData = 'detail'; },
      (rows: Row[]) => { rows[0]!.extraData = { problemType: 3 }; },
    ]) {
      expect(() => parseAnjun(changed('in-transit', change), IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseAnjun('reply', IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an unknown number, a moved route, a refused token, a firewall block and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(routed(() => reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('service-error'))).rejects.toMatchObject({ kind: 'indeterminate' });
    // The page reads a missing parcel from a 200 reply: a 404 or a redirect is a moved route.
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://anjuntrack.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    // A missing, stale or unreadable token gets an empty 403.
    await expect(lookup('', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(SAFELINE, { headers: { 'Content-Type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Anjun</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a known number and the unknown-number answer, and asks nothing for a number Anjun does not issue', async () => {
    const fetcher = routed(() => reply(fixture('delivered')));
    // The delivery in Brazil, on Brasília's clock, dates the last activity.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-03-14T18:42:10.000Z', finished: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const unknown = routed(() => reply(fixture('not-found')));
    await expect(carrier(unknown).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(unknown).recognize!(CORREIOS)).resolves.toEqual({ known: false });
    // Anjun Express is asked too before the number counts as unknown.
    expect(unknown.mock.calls.map(([url]) => String(url).split('?')[0])).toEqual([ANJUN_API, ANJUN_EXPRESS_API]);
  });

  it('rejects numbers Anjun does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [CORREIOS, 'AJ26030100000010', 'AJ2603010000001010', 'AB260301000000101', 'KW999999999990BR', 'KW99999999999901', `AJ${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(fetcher).track({ number: IN_TRANSIT }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeAnjunNumber('aj 2603-0100-0000-101')).toBe(DELIVERED);
    expect(normalizeAnjunNumber('kw 9999999999901 br')).toBe('KW9999999999901BR');
  });

  it('tries once more after a failed connection, and ends a hanging read inside the budget', async () => {
    const clock = fakeBudgetClock();
    let calls = 0;
    const flaky = vi.fn<typeof fetch>().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return reply(fixture('delivered'));
    });
    await clock.settle(expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' }));
    // The tracker is asked twice; Anjun Express once more, for the scans the delivered parcel's history lacks.
    const asked = flaky.mock.calls.filter(([url]) => String(url).startsWith(ANJUN_API));
    expect(asked).toHaveLength(2);
    // Each try builds its own token.
    const tokens = asked.map(([, init]) => (init!.headers as Record<string, string>).token);
    expect(new Set(tokens).size).toBe(2);
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    const started = Date.now();
    await clock.settle(expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 60 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('asks Anjun Express for a number the tracker does not know, with the same token, and keeps its history', async () => {
    const fetcher = routed(() => reply(fixture('not-found')), () => reply(fixture('express-in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const tracker = new AnjunTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' });
    await expect(tracker.fetch(DOMESTIC, { budgetMs: 1000 })).resolves.toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(ANJUN_EXPRESS_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: JSON.stringify({ trackNos: DOMESTIC }),
      headers: { 'Content-Type': 'application/json', 'Accept-Language': 'pu', 'User-Agent': 'SyntheticHost/1.0' } });
    expect((init!.headers as Record<string, string>).token).toMatch(/^[A-Za-z0-9+/]{171}=$/);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'direct', outcome: 'not_found' }));
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'brazil', outcome: 'ok', fallbackFrom: 'direct' }));
  });

  it('keeps the tracker’s answer when Anjun Express has no scans, and Anjun Express’s own failures apart', async () => {
    const track = (tracker: string, express: () => Response) => carrier(routed(() => reply(fixture(tracker)), express)).track({ number: UNKNOWN });
    await expect(track('not-found', () => reply(fixture('express-unknown')))).rejects.toMatchObject({ kind: 'not_found', name: 'NotFoundError' });
    await expect(track('not-found', () => reply(changed('express-unknown', (rows) => { rows[0]!.nodeDataList = []; }))))
      .rejects.toMatchObject({ kind: 'not_found' });
    const noScans = { code: 500, msg: '无此单号轨迹信息!', data: '', extra: '' };
    // The tracker lists that number, which Anjun Express's silence takes nothing from.
    await expect(carrier(routed(() => reply(noScans), () => reply(fixture('express-unknown')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
    // A record for another number, a failed lookup, a refused token and a block are its own.
    await expect(carrier(routed(() => reply(fixture('not-found')), () => reply(fixture('express-in-transit')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'Anjun Express answered for another shipment' });
    await expect(track('not-found', () => reply({ code: 500, msg: 'error', data: null }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track('not-found', () => reply('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track('not-found', () => reply(SAFELINE, { headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'challenge' });
    // A refusal or a failure from the tracker is not asked again elsewhere.
    for (const answer of [() => reply('', { status: 403 }), () => reply(fixture('service-error'))]) {
      const fetcher = routed(answer);
      await carrier(fetcher).track({ number: DELIVERED }).catch(() => undefined);
      expect(fetcher.mock.calls.every(([url]) => String(url).startsWith(ANJUN_API))).toBe(true);
    }
  });

  it('adds the scans Anjun Express lists and the tracker leaves out, once a parcel from abroad has reached Brazil', async () => {
    // The tracker without the flight's arrival in Brazil, as it answers for parcels on the line through São Paulo.
    const tracker = () => reply(changed('delivered', (rows, body) => {
      body.data = rows.filter((row) => row.stateCode !== 'arrival_at_destination_airport');
    }));
    const node = (dateTime: string, statusCode: string, status: string) => ({ address: '', dateTime, status, statusCode,
      problemType: '', statusDetail: 'CROSS_BORDER', content: null, timezone: null });
    const express = () => reply(changed('express-in-transit', (rows) => {
      rows[0]!.trackNo = DELIVERED;
      rows[0]!.nodeDataList = [node('11-03-2026 10:21:40', 'TFK _has_ been_ scanned', 'Entrada no armazém alfândegado de TFK'),
        node('11-03-2026 10:21:40', 'clearance_successful', 'despacho aduaneiro'),
        node('09-03-2026 21:10:00', 'arrival_at_destination_airport', 'Chegada ao aeroporto do país de destino')];
    }));
    const fetcher = routed(tracker, express);
    const result = await carrier(fetcher).track({ number: DELIVERED });
    expect(fetcher.mock.calls.map(([url]) => String(url).split('?')[0])).toEqual([ANJUN_API, ANJUN_EXPRESS_API]);
    expect(result).toMatchObject({ status: 'delivered', last_status_text: 'O pacote foi assinado. Recebido por Sample Person', signed_by: 'Sample Person' });
    // The arrival and the clearance are on Brasília's clock, as the tracker's own clearance scans are. The clearance
    // follows the entry in the customs warehouse of its second. A scan the tracker has is not repeated, and the
    // line's tag is not shown.
    const released = result.events!.findIndex((event) => event.provider_code === 'Customs_clearance_completed_and_released');
    expect(result.events!.slice(released, released + 5).map((event) => [event.provider_code, event.local_time, event.time ?? null, event.description]))
      .toEqual([
        ['Customs_clearance_completed_and_released', '2026-03-11T13:05:12', '2026-03-11T13:05:12-03:00', 'Pacote Liberado Aguadando a Coleta de Last Mile'],
        ['clearance_successful', '2026-03-11T10:21:40', '2026-03-11T10:21:40-03:00', 'despacho aduaneiro'],
        ['TFK _has_ been_ scanned', '2026-03-11T10:21:40', '2026-03-11T10:21:40-03:00', 'Entrada no armazém alfândegado de TFK'],
        ['custody_receipt', '2026-03-10T18:30:00', '2026-03-10T18:30:00-03:00', 'Recebimento de cargas no armazém courier'],
        ['arrival_at_destination_airport', '2026-03-09T21:10:00', '2026-03-09T21:10:00-03:00', 'Chegada ao aeroporto do país de destino'],
      ]);
    expect(result.events!.filter((event) => event.provider_code === 'TFK _has_ been_ scanned')).toHaveLength(1);
    expect(result.events!.map((event) => event.stage)).toContain('in_transit');
    expect(JSON.stringify(result)).not.toContain('CROSS_BORDER');

    // Anjun Express's failure, or its silence, leaves the tracker's answer as it is.
    const alone = await carrier(routed(tracker, () => reply('', { status: 403 }))).track({ number: DELIVERED });
    expect(alone.events!.map((event) => event.provider_code)).not.toContain('clearance_successful');
    for (const answer of [() => reply(fixture('express-unknown')), () => reply({ code: 500, msg: 'error', data: null }),
      () => { throw new TypeError('fetch failed'); }]) {
      await expect(carrier(routed(tracker, answer)).track({ number: DELIVERED })).resolves.toEqual(alone);
    }
    // A parcel still in China, or the lookup recognition makes, asks the tracker only.
    const inChina = routed(() => reply(changed('delivered', (rows, body) => { body.data = rows.slice(-5); })), express);
    await carrier(inChina).track({ number: DELIVERED });
    const recognized = routed(tracker, express);
    await carrier(recognized).recognize!(DELIVERED);
    for (const asked of [inChina, recognized]) expect(asked.mock.calls.every(([url]) => String(url).startsWith(ANJUN_API))).toBe(true);
  });

  describe('Anjun Express behind SafeLine’s script check', () => {
    // The firewall's answer to a request without the cookies its script sets.
    const check = () => reply('<html><script src="https://challenge.rivers.chaitin.cn/challenge/v2/challenge.js"></script></html>',
      { status: 468, headers: { 'Content-Type': 'text/html' } });
    const PASSED = [{ name: 'sl-session', value: 'pass', domain: 'track.anjunexpress.com', path: '/' },
      { name: 'sl-challenge-jwt', value: 'jwt', domain: '.anjunexpress.com', path: '/' },
      { name: 'elsewhere', value: 'unrelated', domain: 'example.com', path: '/' }];
    const browser = (cookies: Row[] | (() => Row[]) = PASSED) => ({ scrape: vi.fn().mockImplementation(async () => ({ url: ANJUN_EXPRESS_PAGE,
      html: '<html><body>Verification Complete</body></html>', cookies: typeof cookies === 'function' ? cookies() : cookies,
      userAgent: 'SyntheticBrowser/1.0', tier: 3, statusCode: 468, capturedResponses: [], raw: {} })) });
    // Anjun Express answers the check until a request carries the session the browser was given.
    const gated = (tracker: () => Response, express: () => Response, session = 'sl-session=pass') =>
      vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        if (!String(url).startsWith(ANJUN_EXPRESS_API)) return tracker();
        return String((init?.headers as Record<string, string> | undefined)?.Cookie ?? '').includes(session) ? express() : check();
      });
    const withBrowser = (fetcher: typeof fetch, trawl: ReturnType<typeof browser> | null, recorder = NOOP_RECORDER) =>
      adapter({ fetcher, recorder, env: {}, trawl: trawl as unknown as TrawlClient | null, browserExecutablePath: null });
    const notFound = () => reply(fixture('not-found'));
    const noScans = () => reply({ code: 500, msg: '无此单号轨迹信息!', data: '', extra: '' });
    const expressCalls = (fetcher: ReturnType<typeof gated>) => fetcher.mock.calls.filter(([url]) => String(url) === ANJUN_EXPRESS_API);

    it('reports the check as a challenge, never as a missing parcel, without the browser service', async () => {
      for (const tracker of [notFound, noScans]) {
        await expect(withBrowser(gated(tracker, () => reply(fixture('express-in-transit'))), null).track({ number: DOMESTIC }))
          .rejects.toMatchObject({ kind: 'challenge', status: 468 });
      }
      // The tracker behind the same check is a challenge too, which the browser service is not asked about.
      const trawl = browser();
      await expect(withBrowser(vi.fn<typeof fetch>().mockImplementation(async () => check()), trawl).track({ number: DOMESTIC }))
        .rejects.toMatchObject({ kind: 'challenge', status: 468 });
      expect(trawl.scrape).not.toHaveBeenCalled();
    });

    it('passes the check once in the browser, asks Anjun Express again with its cookies, and sends them while they last', async () => {
      const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
      const trawl = browser();
      const fetcher = gated(notFound, () => reply(fixture('express-in-transit')));
      const anjun = withBrowser(fetcher, trawl, recorder);
      await expect(anjun.track({ number: DOMESTIC })).resolves.toMatchObject({ status: 'in_transit' });
      expect(trawl.scrape).toHaveBeenCalledTimes(1);
      const [request] = trawl.scrape.mock.calls[0]!;
      expect(request).toMatchObject({ url: ANJUN_EXPRESS_PAGE, skipHttp: true, maxTier: 3 });
      expect(JSON.stringify(request)).not.toContain(DOMESTIC);
      // Only the host's own cookies go, with the browser's user agent.
      expect(expressCalls(fetcher).at(-1)![1]!.headers).toMatchObject({ Cookie: 'sl-session=pass; sl-challenge-jwt=jwt', 'User-Agent': 'SyntheticBrowser/1.0' });
      expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'brazil', outcome: 'challenge' }));
      expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'trawl', outcome: 'ok', fallbackFrom: 'brazil' }));
      // The next lookups, recognition's included, send the cookies straight away and open no browser.
      fetcher.mockClear();
      await expect(anjun.track({ number: DOMESTIC })).resolves.toMatchObject({ status: 'in_transit' });
      await expect(anjun.recognize!(DOMESTIC)).resolves.toMatchObject({ known: true });
      expect(trawl.scrape).toHaveBeenCalledTimes(1);
      expect(expressCalls(fetcher)).toHaveLength(2);
      // Once its cookies expire, or after half an hour, the browser passes the check again.
      let clock = Date.UTC(2026, 2, 1);
      const expiring = () => PASSED.map((cookie) => ({ ...cookie, expires: clock / 1_000 + 600 }));
      for (const [cookies, minutes] of [[expiring, 10], [() => PASSED, 30]] as const) {
        const start = clock;
        const lapsing = browser(cookies);
        const again = new AnjunTracker({ fetcher: gated(notFound, () => reply(fixture('express-in-transit'))),
          trawl: lapsing as unknown as TrawlClient, now: () => clock });
        await again.fetch(DOMESTIC);
        clock = start + (minutes - 1) * 60_000;
        await again.fetch(DOMESTIC);
        expect(lapsing.scrape).toHaveBeenCalledTimes(1);
        clock = start + minutes * 60_000;
        await again.fetch(DOMESTIC);
        expect(lapsing.scrape).toHaveBeenCalledTimes(2);
      }
    });

    it('keeps the challenge when the check stays, and the tracker’s answer when Anjun Express has no scans either', async () => {
      // A browser that got no session from the firewall, or a session the firewall no longer takes.
      await expect(withBrowser(gated(notFound, () => reply(fixture('express-in-transit'))), browser(PASSED.slice(2))).track({ number: DOMESTIC }))
        .rejects.toMatchObject({ kind: 'challenge' });
      const stale = gated(notFound, () => reply(fixture('express-in-transit')), 'sl-session=renewed');
      const trawl = browser();
      const anjun = withBrowser(stale, trawl);
      await expect(anjun.track({ number: DOMESTIC })).rejects.toMatchObject({ kind: 'challenge', status: 468 });
      // The refused session is dropped, so the next lookup passes the check afresh.
      await anjun.track({ number: DOMESTIC }).catch(() => undefined);
      expect(trawl.scrape).toHaveBeenCalledTimes(2);
      expect(expressCalls(stale).map(([, init]) => (init!.headers as Record<string, string>).Cookie)).toEqual([undefined, 'sl-session=pass; sl-challenge-jwt=jwt',
        undefined, 'sl-session=pass; sl-challenge-jwt=jwt']);
      await expect(withBrowser(gated(notFound, () => reply(fixture('express-unknown'))), browser()).track({ number: UNKNOWN }))
        .rejects.toMatchObject({ kind: 'not_found', name: 'NotFoundError' });
      await expect(withBrowser(gated(noScans, () => reply(fixture('express-unknown'))), browser()).track({ number: UNKNOWN }))
        .rejects.toMatchObject({ name: 'NoHistoryError' });
    });

    it('has lookups that meet the check together wait for the browser one opened, and open their own when it failed', async () => {
      const slow = (results: Row[][]) => {
        const trawl = browser();
        trawl.scrape.mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return { url: ANJUN_EXPRESS_PAGE, html: '', cookies: results.shift() ?? PASSED, userAgent: 'SyntheticBrowser/1.0', tier: 3,
            statusCode: 468, capturedResponses: [], raw: {} };
        });
        return trawl;
      };
      const shared = slow([PASSED]);
      const anjun = withBrowser(gated(notFound, () => reply(fixture('express-in-transit'))), shared);
      const together = await Promise.all([anjun.track({ number: DOMESTIC }), anjun.track({ number: DOMESTIC }), anjun.track({ number: DOMESTIC })]);
      expect(together.map((result) => result.status)).toEqual(['in_transit', 'in_transit', 'in_transit']);
      expect(shared.scrape).toHaveBeenCalledTimes(1);
      // A browser that got no session fails its own lookup; the one waiting for it opens another.
      const failing = slow([PASSED.slice(2), PASSED]);
      const again = withBrowser(gated(notFound, () => reply(fixture('express-in-transit'))), failing);
      const settled = await Promise.allSettled([again.track({ number: DOMESTIC }), again.track({ number: DOMESTIC })]);
      expect(settled.map((outcome) => outcome.status)).toEqual(['rejected', 'fulfilled']);
      expect(failing.scrape).toHaveBeenCalledTimes(2);
      // A lookup that stops waiting leaves the opening to the others.
      const opening = slow([PASSED]);
      const tracker = new AnjunTracker({ fetcher: gated(notFound, () => reply(fixture('express-in-transit'))), trawl: opening as unknown as TrawlClient });
      const first = tracker.fetch(DOMESTIC);
      await vi.waitFor(() => expect(opening.scrape).toHaveBeenCalledTimes(1));
      const stopped = new AbortController();
      const waiting = tracker.fetch(DOMESTIC, { signal: stopped.signal });
      stopped.abort(new Error('stopped'));
      await expect(waiting).rejects.toBeTruthy();
      await expect(first).resolves.toMatchObject({ status: 'in_transit' });
      expect(opening.scrape).toHaveBeenCalledTimes(1);
    });

    it('leaves the browser closed for recognition', async () => {
      const trawl = browser();
      await expect(withBrowser(gated(notFound, () => reply(fixture('express-in-transit'))), trawl).recognize!(DOMESTIC))
        .rejects.toMatchObject({ kind: 'challenge' });
      expect(trawl.scrape).not.toHaveBeenCalled();
    });

    it('adds Anjun Express’s scans behind the check when the browser fits in the budget, and leaves the tracker’s answer otherwise', async () => {
      const tracker = () => reply(changed('delivered', (rows, body) => {
        body.data = rows.filter((row) => row.stateCode !== 'arrival_at_destination_airport');
      }));
      const express = () => reply(changed('express-in-transit', (rows) => {
        rows[0]!.trackNo = DELIVERED;
        rows[0]!.nodeDataList = [{ address: '', dateTime: '11-03-2026 10:21:40', status: 'despacho aduaneiro', statusCode: 'clearance_successful',
          problemType: '', statusDetail: 'CROSS_BORDER', content: null, timezone: null }];
      }));
      const trawl = browser();
      const result = await withBrowser(gated(tracker, express), trawl).track({ number: DELIVERED });
      expect(trawl.scrape).toHaveBeenCalledTimes(1);
      expect(result.events!.map((event) => event.provider_code)).toContain('clearance_successful');
      const short = browser();
      const alone = await withBrowser(gated(tracker, express), short).track({ number: DELIVERED }, { budgetMs: 20_000 });
      expect(short.scrape).not.toHaveBeenCalled();
      expect(alone).toMatchObject({ status: 'delivered' });
      expect(alone.events!.map((event) => event.provider_code)).not.toContain('clearance_successful');
    });
  });

  it('reads Anjun Express’s scans day first on Brasília’s clock, with their places as town and state only', () => {
    const result = parseAnjunExpress(fixture('express-in-transit'), DOMESTIC.toLowerCase());
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'O pacote chegou ao centro de trânsito', last_update: '2026-05-12T21:09:46-03:00' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage ?? null, event.location ?? null])).toEqual([
      ['2026-05-12T21:09:46', 'transfer_in_storage', 'in_transit', 'Sample Hub / MT'],
      ['2026-05-11T20:19:39', 'transfer_out_storage', 'in_transit', 'Sample Origin / SP'],
      ['2026-05-10T01:10:31', 'transfer_in_storage', 'in_transit', 'Sample Origin / SP'],
      ['2026-05-09T15:31:26', 'collected', 'accepted', 'Sample Origin / SP'],
    ]);
    // Also the scan in Mato Grosso, an hour behind, and the collection, whose place follows the sender's street, which is not kept.
    expect(result.events!.map((event) => event.time)).toEqual(['2026-05-12T21:09:46-03:00', '2026-05-11T20:19:39-03:00',
      '2026-05-10T01:10:31-03:00', '2026-05-09T15:31:26-03:00']);
    expect(new Set(result.events!.map((event) => `${event.time_zone} ${event.time_zone_basis}`))).toEqual(new Set(['America/Sao_Paulo carrier']));
    expect(JSON.stringify(result)).not.toMatch(/Sample (?:sender|Courier)|Rua|SP-01|-23\.0/);
    // Of the recipient, the reply names the town.
    expect(result).toMatchObject({ destination_country: 'BR', receiver_address: 'Sample City / RO' });
    expect(viewerText(result)).not.toContain('Sample City');
    for (const destination of [null, '', 'Sample City', 'Rua Sample, 000 - Sample City / RO']) {
      expect(parseAnjunExpress(changed('express-in-transit', (rows) => { rows[0]!.destination = destination; }), DOMESTIC)).not.toHaveProperty('receiver_address');
    }
    for (const change of [
      (rows: Row[]) => { (rows[0]!.nodeDataList as Row[])[0]!.dateTime = '2026-05-12 21:09:46'; },
      (rows: Row[]) => { (rows[0]!.nodeDataList as Row[])[0]!.dateTime = '31-02-2026 21:09:46'; },
      (rows: Row[]) => { (rows[0]!.nodeDataList as Row[])[0]!.status = ''; },
      (rows: Row[]) => { rows[0]!.nodeDataList = 'scans'; },
      (rows: Row[]) => { (rows[0]!.nodeDataList as unknown[])[0] = 'scan'; },
      (_rows: Row[], body: Reply) => { body.data = 'records' as never; },
    ]) {
      expect(() => parseAnjunExpress(changed('express-in-transit', change), DOMESTIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseAnjunExpress(fixture('express-unknown'), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads a state spelled out as its two letters, and dates the scan as another in Brazil', () => {
    const at = (address: string) => parseAnjun(changed('delivered', (rows) => { rows[0]!.address = address; }), DELIVERED).events![0]!;
    expect(at('Sample Town / Distrito Federal')).toMatchObject({ location: 'Sample Town / DF', time_zone: 'America/Sao_Paulo' });
    expect(at('Sample Town / Distrito Federal')).toEqual(at('Sample Town / DF'));
    expect(at('Sample Town / São Paulo').location).toBe('Sample Town / SP');
    expect(at('Sample Town / Elsewhere').location).toBe('Sample Town / Elsewhere');
  });

  it('dates an Anjun Express scan without a place on Brazil\'s clock, not on Anjun\'s in China', () => {
    // A parcel collected from its sender, with no other scan yet: the collection names the sender's street, which is not kept,
    // and after it the town and state, which are, and which date the scan on Brasília's clock.
    const collectedIn = (address: string) => parseAnjunExpress(changed('express-in-transit', (rows) => {
      rows[0]!.nodeDataList = (rows[0]!.nodeDataList as Row[]).slice(-1).map((row) => ({ ...row, address }));
    }), DOMESTIC);
    const collected = collectedIn('Rua Sample 100, Sample Origin / SP');
    expect(collected).toMatchObject({ last_update: '2026-05-09T15:31:26-03:00' });
    expect(dateLocalClocks('anjun', collected).events).toMatchObject([
      { local_time: '2026-05-09T15:31:26', time: '2026-05-09T15:31:26-03:00', time_zone: 'America/Sao_Paulo', time_zone_basis: 'carrier' },
    ]);
    // Also in Rondônia, whose own clock is an hour behind.
    expect(collectedIn('Rua Sample 100, Example Town / RO').events).toMatchObject([
      { local_time: '2026-05-09T15:31:26', time: '2026-05-09T15:31:26-03:00', time_zone: 'America/Sao_Paulo', time_zone_basis: 'carrier' },
    ]);
    // With no state after the street, it takes the destination's clock.
    const unplaced = collectedIn('Rua Sample 100');
    expect(unplaced.events![0]).not.toHaveProperty('time');
    expect(dateLocalClocks('anjun', unplaced).events).toMatchObject([
      { time: '2026-05-09T15:31:26-03:00', time_zone: 'America/Sao_Paulo', time_zone_basis: 'destination' },
    ]);
    expect(collectedIn('Rua Sample 100, Example Town / RO').events![0]).toMatchObject({ location: 'Example Town / RO' });
    expect(JSON.stringify(collectedIn('Rua Sample 100, Example Town / RO'))).not.toContain('Rua');
  });

  it('routes a number filed under Anjun, or detected as one of its numbers, to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'anjun' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'anjun', source: 'anjun', result: { current_stage: 'delivered' } });
    await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'anjun', source: 'anjun' });
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(ANJUN_API))).toBe(true);
  });
});

describe('Anjun numbers', () => {
  it('claims AJ, a date and nine digits', () => {
    for (const number of [DELIVERED, IN_TRANSIT, UNKNOWN, 'AJ251231999999999']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'anjun', confidence: 'high' });
      expect(recognitionAskedCarriers(number), number).not.toContain('anjun');
    }
    for (const number of ['AJ2603010000001', 'AJ2603010000001010', 'AK260301000000101']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('anjun');
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('anjun');
    }
  });

  it('suggests Anjun for AJ and fifteen digits without a date, and asks its tracker', () => {
    for (const number of ['AJ269900000000901', 'AJ261301000000101', 'AJ260132000000101', 'AJ260300000000101']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['anjun'] });
      expect(recognitionAskedCarriers(number), number).toEqual(['anjun']);
    }
    // Colis Privé's composites can end in the postcode of the address: it is asked too, for France.
    expect(recognitionAskedCarriers('AJ269900000075001')).toEqual(expect.arrayContaining(['anjun', 'colis-prive']));
  });

  it('suggests Anjun beside iMile for KW, thirteen digits and BR, which both trackers answer', () => {
    expect(detectCarrierMatch('KW9999999999901BR')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['anjun', 'imile'] });
    expect(recognitionAskedCarriers('KW9999999999901BR')).toEqual(['imile', 'anjun']);
    for (const number of ['KW999999999990BR', 'KW99999999999901BRA', 'KW9999999999901US']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('anjun');
    }
  });

  it('names Anjun for its own numbers in its links, and leaves a Correios number in them to Correios', () => {
    for (const link of [`https://anjuntrack.com/trackQuery?t=${DELIVERED}`, `https://pu.anjuntrack.com/trajectory?orderNum=${DELIVERED}`,
      `https://anjunexpress.com/trackPackage?tracking=${DELIVERED}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: 'anjun', source: 'link' });
    }
    expect(parseTrackingInput('https://pu.anjuntrack.com/trackQuery?t=NC000000001BR').carrier).not.toBe('anjun');
  });
});

describe('Anjun status vocabulary', () => {
  it('records every code the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code?: string; wording?: string; stage: string }[]) {
      if (!entry.code) continue;
      expect(statusMap.stage(entry.code, (entry.wording ?? '').toLowerCase()), entry.code).toBe(entry.stage);
      expect(anjunStage(entry.code, entry.wording ?? '')?.stage, entry.code).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'LM _has _collected', description: 'Objeto coletado' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'synthetic_code', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    expect(anjunStage('DELIVERY_FAILED', 'Synthetic note')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    // A collection from the sender that failed leaves the parcel with them.
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'collect_failed', description: 'Coleta falhou: Pacote não disponível' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // On its way back to a transit centre for its return: a problem, not a parcel under way to the recipient.
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'back_send', description: 'O pacote está a caminho do centro de trânsito para devolução.' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    // A misroute to a base that does not serve the address is no attempt at the door.
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'delivery_failed', description: 'A entrega falhou: Pacote não pertence à Base' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Nor is a parcel stopped on its way, which goes back to the sender.
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'delivery_failed', description: 'A entrega falhou: O pacote foi interceptado' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'anjun', providerCode: 'delivery_failed', description: 'A entrega falhou: Cliente ausente' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(anjunStage('synthetic_code', 'Synthetic note')).toBeNull();
    // `delivering` files the courier's round to the recipient too.
    expect(anjunStage('delivering', 'Objeto saiu para entrega ao destinatário')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(anjunStage('delivering', 'O pacote está a caminho do centro de trânsito')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });
});
