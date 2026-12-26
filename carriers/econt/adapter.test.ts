import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ECONT_AUTHORIZE_URL, ECONT_OFFICES_URL, ECONT_TRACE_URL, EcontTracker } from './adapter.js';
import { parseEcont } from './parser.js';
import { econtScan, econtSummaryStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '9000000000001';
const READY = '9000000000002';
const PREPARED = '9000000000003';
const UNKNOWN = '9000000000009';
const TOKEN = '00000000-0000-4000-8000-000000000001';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(text(name));
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const grant = (token = TOKEN) => new Response(null, { status: 302, headers: {
  Location: `https://www.econt.com/trace/oauth/process-token.html#access_token=${token}&token_type=bearer&expires_in=3599&scope=read%20write` } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
type Track = { trace: { time: string; event: string | null; isReceipt?: boolean }[]; storage: string | null; shortDeliveryStatus: string | null };
const track = (payload: unknown) => (payload as { tracks: [Track] }).tracks[0];

/** A transport that grants a session and answers the trace service with the given replies in turn. */
function econt(...replies: (() => Response)[]) {
  return vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (String(input) === ECONT_AUTHORIZE_URL) return grant();
    const next = replies.length > 1 ? replies.shift()! : replies[0]!;
    return next();
  });
}

describe('Econt HTTP adapter', () => {
  it('opens a guest session once and posts the whole number with it', async () => {
    const fetcher = econt(() => json(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const tracker = new EcontTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' });
    await expect(tracker.fetch(' 9000 0000 00001 ', { budgetMs: 1000.5 })).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker.fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([ECONT_AUTHORIZE_URL, ECONT_TRACE_URL, ECONT_TRACE_URL]);
    const [, authorize] = fetcher.mock.calls[0]!;
    expect(authorize).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const [, trace] = fetcher.mock.calls[1]!;
    expect(trace).toMatchObject({ method: 'POST', body: JSON.stringify({ waybillNumber: [DELIVERED], source: 'external' }),
      signal: expect.any(AbortSignal), headers: { Accept: 'application/json', 'Content-Type': 'application/json',
        Authorization: `Bearer ${TOKEN}`, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'econt', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(2);
  });

  it('reads a delivered shipment newest first in Sofia time, with its sender, its recipient, its couriers and who took it, without order numbers', () => {
    const result = parseEcont(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-05T12:00:00+02:00', delivered_at: '2026-03-04T11:45:00+02:00',
      timezone: 'Europe/Sofia', sender_name: 'Example Shop', receiver_name: 'Synthetic Recipient', courier_name: 'Drug Kurier',
      signed_by: 'Synthetic Recipient' });
    expect(result.pickup_point).toBeUndefined();
    expect(result.events!.map(event => [event.time, event.provider_code, event.stage ?? null, event.description, event.location ?? null])).toEqual([
      ['2026-03-05T12:00:00+02:00', 'receipt', null, 'Return receipt: Delivered: Example Shop', null],
      ['2026-03-04T11:45:00+02:00', 'client', 'delivered', 'Delivered: Synthetic Recipient', null],
      ['2026-03-04T09:00:00+02:00', 'courier', 'out_for_delivery', 'Submitted to courier: Drug Kurier', null],
      ['2026-03-03T17:20:00+02:00', 'failed_delivery', 'failed_attempt', 'Failed delivery (Absent receiver)', 'Obraztsovo Iztok'],
      ['2026-03-03T10:00:00+02:00', 'instruction', null, 'Change delivery terms: change of delivery address', null],
      ['2026-03-03T08:15:00+02:00', 'courier', 'out_for_delivery', 'Submitted to courier: Drug Kurier', null],
      ['2026-03-03T02:40:00+02:00', 'office', 'in_transit', 'Arrival at an office', 'Obraztsovo LC'],
      ['2026-03-02T18:30:00+02:00', 'courier_direction', 'in_transit', 'Received by line-haul: Primergrad - Obraztsovo', null],
      ['2026-03-02T16:05:00+02:00', 'office', 'in_transit', 'Arrival at an office', 'Primergrad Tsentar'],
      ['2026-03-02T15:10:00+02:00', 'courier', 'accepted', 'Submitted to courier: Primeren Kurier', null],
    ]);
    for (const dropped of ['Куриер', '260303000001', 'Отсъствие']) expect(JSON.stringify(result)).not.toContain(dropped);
    for (const name of ['Synthetic Recipient', 'Drug Kurier']) expect(viewerText(result)).not.toContain(name);
    // A name the reply lacks leaves its field out. The courier who took the parcel from the sender is not the round's.
    const unnamed = fixture('delivered') as { tracks: Array<{ senderName: unknown; receiverName: unknown; trace: Array<{ event: string | null; name: string; nameLatin: string }> }> };
    Object.assign(unnamed.tracks[0]!, { senderName: '', receiverName: null });
    for (const row of unnamed.tracks[0]!.trace) if (row.event === 'client' || row.nameLatin === 'Drug Kurier') Object.assign(row, { name: '', nameLatin: '' });
    const bare = parseEcont(unnamed, DELIVERED);
    for (const field of ['sender_name', 'receiver_name', 'courier_name', 'signed_by']) expect(bare).not.toHaveProperty(field);
    expect(bare.events![1]!.description).toBe('Delivered');
    expect(bare.events!.at(-1)!.description).toBe('Submitted to courier: Primeren Kurier');
  });

  it('names the courier of the round until the parcel is back at an office', () => {
    const undelivered = (...later: Track['trace']) => {
      const payload = fixture('delivered');
      const shipment = track(payload);
      Object.assign(shipment, { shortDeliveryStatus: null, storage: null });
      shipment.trace = [...shipment.trace.filter((row) => row.event !== 'client' && !row.isReceipt), ...later];
      return parseEcont(payload, DELIVERED);
    };
    expect(undelivered()).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Drug Kurier' });
    const back = undelivered({ event: 'office', time: '2026-03-04 18:00:00' });
    expect(back.current_stage).toBe('in_transit');
    expect(back).not.toHaveProperty('courier_name');
  });

  it('names the storing office as the pickup point in summer time, only when one of its scans names it', () => {
    const ready = parseEcont(fixture('ready'), READY);
    expect(ready).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'At office',
      pickup_point: 'Obraztsovo - Primerna', last_update: '2026-07-09T03:10:00+03:00' });
    // The storing office's arrival, the newest move, gives the stage its clock.
    expect(ready.events![0]).toMatchObject({ provider_code: 'office', time: '2026-07-09T03:10:00+03:00', stage: 'ready_for_pickup' });
    expect(ready.events!.slice(1).map(event => event.stage)).not.toContain('ready_for_pickup');
    const elsewhere = fixture('ready');
    track(elsewhere).storage = 'Друг офис';
    const moving = parseEcont(elsewhere, READY);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(moving.pickup_point).toBeUndefined();
    expect(moving.events![0]!.stage).toBe('in_transit');
    // A later move out of the storing office leaves its arrival a transit scan.
    const later = fixture('ready');
    track(later).trace.unshift({ ...track(later).trace[1]!, time: '2026-07-09 05:00:00' });
    expect(parseEcont(later, READY).events!.map(event => event.stage)).not.toContain('ready_for_pickup');
  });

  it('keeps a parcel stored at a logistics centre on its way', () => {
    for (const [name, nameLatin] of [['Образцово НЛЦ', 'Obraztsovo NLC'], ['Образцово ЛЛЦ Запад', 'Obraztsovo LLC Zapad'], ['Образцово ЛЦ', 'Obraztsovo LC']]) {
      const sorted = fixture('ready');
      const rows = track(sorted).trace.slice(0, 3);
      Object.assign(rows[2]!, { name, nameLatin });
      Object.assign(track(sorted), { trace: rows, storage: name });
      const result = parseEcont(sorted, READY);
      expect(result, name).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'At office' });
      expect(result.events![0], name).toMatchObject({ location: nameLatin, stage: 'in_transit' });
      expect(result.pickup_point, name).toBeUndefined();
    }
  });

  it('reads a printed label as registered, and a found shipment without scans as a summary', () => {
    expect(parseEcont(fixture('prepared'), PREPARED)).toMatchObject({ status: 'pending', current_stage: 'registered',
      last_status_text: 'Awaiting delivery to Econt', events: [{ time: '2026-10-05T10:30:00+03:00', provider_code: 'prepared',
        stage: 'registered', description: 'Awaiting delivery to Econt' }] });
    const empty = fixture('prepared');
    track(empty).trace = [];
    expect(parseEcont(empty, PREPARED)).toMatchObject({ status: 'pending', current_stage: 'registered', summary_only: true, events: [] });
    const unknown = fixture('ready');
    track(unknown).shortDeliveryStatus = 'Нов статус';
    track(unknown).trace.push({ event: 'weighed', time: '2026-07-09 04:00:00' });
    const unmapped = parseEcont(unknown, READY);
    expect(unmapped).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'At office' });
    expect(unmapped.events![0]).toEqual({ time: '2026-07-09T04:00:00+03:00', provider_code: 'weighed', description: 'weighed' });
  });

  it('keeps the text the page shows after a notice, a redirection, a return and a destruction', () => {
    const told = fixture('ready');
    track(told).trace = ['info', 'redirect', 'return', 'destroy'].map((event, index) => (
      { event, time: `2026-07-0${index + 1} 09:00:00`, name: 'Примерен текст', nameLatin: 'Sample text' }));
    expect(parseEcont(told, READY).events!.map((event) => event.description).reverse()).toEqual([
      'Information: Sample text', 'Shipment forwarding: Sample text', 'Delivery return: Sample text', 'Shipment destruction: Sample text']);
  });

  it('reads the way back from the scan that starts it until the sender has the parcel', () => {
    const way = fixture('ready');
    track(way).shortDeliveryStatus = 'Arrived in office';
    track(way).trace = [
      { event: 'office', time: '2026-07-06 09:00:00' },
      { event: 'return', time: '2026-07-07 09:00:00' },
      { event: 'office', time: '2026-07-08 09:00:00' },
    ];
    const back = parseEcont(way, READY);
    expect(back.current_stage).toBe('exception');
    expect(back.events!.map((event) => [event.provider_code, event.stage, event.return_state ?? null])).toEqual([
      ['office', 'exception', 'under_way'], ['return', 'exception', 'under_way'], ['office', 'in_transit', null]]);
  });

  it('keeps a clock the autumn change repeats or the spring change skips as Sofia local time', () => {
    const payload = fixture('prepared');
    track(payload).trace = [
      { event: 'office', time: '2026-03-29 03:30:00' },
      { event: 'office', time: '2026-10-25 03:30:00' },
      { event: 'office', time: '2026-10-25 04:30:00' },
    ];
    expect(parseEcont(payload, PREPARED).events!.map(event => event.time ?? event.local_time)).toEqual([
      '2026-10-25T04:30:00+02:00', '2026-10-25T03:30:00', '2026-03-29T03:30:00',
    ]);
  });

  it('binds the reply to the whole requested number and rejects malformed replies', () => {
    expect(() => parseEcont(fixture('delivered'), '9000000000008')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const twice = fixture('delivered') as { tracks: unknown[] };
    twice.tracks.push(twice.tracks[0]);
    expect(() => parseEcont(twice, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const undated = fixture('delivered');
    track(undated).trace[1]!.time = '02.03.2026 16:05';
    expect(() => parseEcont(undated, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const unflagged = fixture('delivered') as { tracks: [Record<string, unknown>] };
    delete unflagged.tracks[0].isFound;
    expect(() => parseEcont(unflagged, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEcont({ status: 'ok', tracks: {} }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEcont({ status: 'error', tracks: [] }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const unknown = fixture('not-found') as { tracks: [{ waybillNumber: number }] };
    expect(() => parseEcont(unknown, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    unknown.tracks[0].waybillNumber = 9000000000008;
    expect(() => parseEcont(unknown, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('recognizes a known shipment and the not-found flag without a browser or recipient inputs', async () => {
    const fetcher = econt(() => json(text('delivered')), () => json(text('not-found')));
    const direct = carrier(fetcher);
    await expect(direct.recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-03-05T10:00:00.000Z', finished: true });
    await expect(direct.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(direct.recognize!('900000000001')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await expect(carrier(econt(() => json(text('not-found')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('gives the office a parcel waits at its address from the public list of offices, and stands without it', async () => {
    const OFFICE = 'Obraztsovo - Primerna';
    const office = (values: object) => ({ name: 'Образцово - Примерна', nameEn: OFFICE,
      address: { fullAddress: ' Образцово ул. Примерна №33', fullAddressEn: ' Obraztsovo  ul. Primerna №33' }, ...values });
    const served = (list: () => Response) => {
      const trace = econt(() => json(text('ready')));
      return vi.fn<typeof fetch>(async (url, init) => String(url) === ECONT_OFFICES_URL ? list() : trace(url, init));
    };
    const fetcher = served(() => json(JSON.stringify({ offices: [office({ name: 'Образцово', nameEn: 'Obraztsovo', address: null }), office({})] })));
    const instance = carrier(fetcher);
    await expect(instance.track({ number: READY })).resolves
      .toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: `${OFFICE}\nObraztsovo ul. Primerna №33` });
    expect(fetcher.mock.calls.at(-1)).toMatchObject([ECONT_OFFICES_URL, { method: 'POST', body: '{"countryCode":"BGR"}' }]);
    // The list is in hand for the next check, and recognition does not need it.
    await instance.track({ number: READY });
    await instance.recognize!(READY);
    expect(fetcher.mock.calls.filter(([url]) => String(url) === ECONT_OFFICES_URL)).toHaveLength(1);
    for (const list of [() => json(JSON.stringify({ offices: [office({ nameEn: 'Obraztsovo' })] })), () => json('{}'), () => json('{}', 503)]) {
      await expect(carrier(served(list)).track({ number: READY })).resolves.toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: OFFICE });
    }
  });

  it('opens a new session once when the trace service rejects the token', async () => {
    const fetcher = econt(() => json('{"error":"invalid_token"}', 401), () => json(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new EcontTracker({ fetcher, recorder }).fetch(DELIVERED)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([ECONT_AUTHORIZE_URL, ECONT_TRACE_URL, ECONT_AUTHORIZE_URL, ECONT_TRACE_URL]);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'refresh', outcome: 'ok' }));
    const refused = econt(() => json('{"error":"invalid_token"}', 401));
    await expect(carrier(refused).track({ number: READY })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(refused).toHaveBeenCalledTimes(4);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [404, 'transport'], [410, 'transport'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s from the trace service as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = econt(() => json('{"status":500,"error":"Internal Server Error"}', status));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
    });

  it('keeps firewall pages, refused sessions and malformed replies apart from missing shipments', async () => {
    const page = '<html><head><title>Request Rejected</title></head><body>The requested URL was rejected.</body></html>';
    for (const [body, kind] of [[page, 'challenge'], ['<html>Maintenance</html>', 'schema'], ['{"tracks":[]}', 'schema']]) {
      await expect(carrier(econt(() => new Response(body))).recognize!(DELIVERED)).rejects.toMatchObject({ kind });
    }
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response(page));
    await expect(carrier(blocked).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    const login = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { Location: 'https://login.econt.com/oauth2/' } }));
    await expect(carrier(login).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
    expect(login).toHaveBeenCalledTimes(1);
  });

  it('rejects numbers Econt does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['900000000001', '90000000000011', '0900000000001', 'EC9000000001']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('routes a shipment filed under Econt to the adapter', async () => {
    const fetcher = econt(() => json(text('delivered')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'econt' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'econt', source: 'econt', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => [ECONT_AUTHORIZE_URL, ECONT_TRACE_URL].includes(String(url)))).toBe(true);
  });
});

describe('Econt status vocabulary', () => {
  it('records every scan code and summary status with the wording and stage the adapter gives it', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage?: string }[]) {
      const { code, stage } = entry;
      if (code !== undefined && code !== 'receipt') {
        expect(econtScan(code)).toEqual({ wording: entry.wording, ...(stage ? { stage } : {}) });
        expect(statusMap.stage(code, entry.wording.toLowerCase())).toBe(stage);
      } else if (code === undefined) {
        expect(econtSummaryStage(entry.wording, true), entry.wording).toBe(stage);
      }
    }
    expect(econtSummaryStage('В офис', false)).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'econt', providerCode: 'client', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    for (const code of ['courier', 'instruction', 'info', 'receipt']) {
      expect(statusMapAnswer({ carrier: 'econt', providerCode: code, description: 'Any wording' }), code).toMatchObject({ kind: 'intentional_gap' });
    }
  });
});
