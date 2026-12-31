import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/pickup.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { normalizeCarrierResult } from '../../core/result/index.js';
import { CttExpressTracker, adapter } from './adapter.js';
import { normalizeCttExpressNumber, parseCttExpress } from './parser.js';
import { classifyCttExpressStatus } from './status.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '0000000000000000000001';
const OTHER = '0000000000000000000002';
const clone = () => structuredClone(fixture);
const json = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });

describe('CTT Express direct tracking', () => {
  it('projects actual history newest first, retaining pickup availability and subsecond clocks', () => {
    const result = normalizeCarrierResult(parseCttExpress(fixture, NUMBER));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', last_status_text: 'Disponible en Punto Collectt Express', last_update: '2026-01-04T10:00:00Z', expected_delivery: null });
    expect(result.events).toHaveLength(7);
    expect(result.events?.map((event) => event.stage)).toEqual(['ready_for_pickup', 'in_transit', 'in_transit', 'exception', 'out_for_delivery', 'in_transit', 'registered']);
    expect(result.events?.[1]!.time).toBe('2026-01-03T12:00:01.017Z');
    expect(result.events?.[2]!.time).toBe('2026-01-03T12:00:00.970Z');
    expect(result.delivered_at).toBeUndefined();
    expect(result.weight_kg).toBe(0.5);
    expect(result.international_tracking_number).toBeUndefined();
    expect(result.events?.every((event) => !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    // The delivery's note and the reason of the failed round follow the labels.
    expect(result.events?.[4]).toMatchObject({ description: 'En reparto (Dejar en portería)', provider_code: '1500' });
    expect(result.events?.[3]).toMatchObject({ description: 'Incidencia en el reparto (Destinatario ausente)', provider_code: '1600' });
    expect(result.receiver_address).toBe('CALLE EJEMPLO 1, Destination Example');
    expect(result.receiver_name).toBeUndefined();
    // CTT Express's own scans carry a code; the entries without one are a provider's words, which the shared rules stage.
    for (const row of statuses.entries) if (row.code) expect(classifyCttExpressStatus(row.code, '', row.wording)?.stage, row.wording).toBe(row.stage);
    expect(classifyCttExpressStatus('constructor')).toBeUndefined();
  });

  it('keeps international transit pending CTT reception as pre-advice', () => {
    const payload = clone();
    payload.data.shipping_history.events = [
      { code: '0000', description: 'Pendiente de recepción en CTT Express', type: 'STATUS', source: 'ITEM_STATUS_V2', event_date: '2026-01-01T10:00:00Z' },
      { code: '3900', description: 'En tránsito internacional. Pendiente de recepción en CTT Express', type: 'STATUS', source: 'ITEM_STATUS_V2', event_date: '2026-01-02T10:00:00Z' },
    ] as typeof payload.data.shipping_history.events;
    const result = normalizeCarrierResult(parseCttExpress(payload, NUMBER));
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: '2026-01-02T10:00:00Z' });
    expect(result.events?.map(event => event.stage)).toEqual(['registered', 'registered']);
    // The sender's own drop-off at a point, before and after it.
    expect(classifyCttExpressStatus('0020')).toEqual({ status: 'pending', stage: 'registered' });
    expect(classifyCttExpressStatus('0030')).toEqual({ status: 'in_transit', stage: 'accepted' });
    expect(classifyCttExpressStatus('0500')).toEqual({ status: 'in_transit', stage: 'accepted' });
    expect(classifyCttExpressStatus('1000')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  });

  it('binds one exact shipment and its single package, rejecting multi-piece completion', () => {
    expect(normalizeCttExpressNumber('000000 000000 0000000001')).toBe(NUMBER);
    for (const raw of ['1000000000000000000001', NUMBER + '000', NUMBER + '002', 'DT000000005PT', '', NUMBER + '?']) expect(() => normalizeCttExpressNumber(raw)).toThrow(InvalidInputError);
    const wrongShipment = clone(); wrongShipment.data.shipping_code = OTHER;
    const wrongPiece = clone(); wrongPiece.data.shipping_history.item_code = OTHER + '001';
    const ambiguousPiece = clone(); ambiguousPiece.data.shipping_history.item_code = NUMBER + '002';
    for (const payload of [wrongShipment, wrongPiece, ambiguousPiece]) expect(() => parseCttExpress(payload, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const count of [undefined, 0, 2, '1']) {
      const multi = { ...fixture, data: { ...fixture.data, item_count: count } };
      expect(() => parseCttExpress(multi, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('routes and retrieves a whole single-package barcode without truncating or appending its counter twice', async () => {
    const packageCode = NUMBER + '001';
    const payload = clone(); payload.data.shipping_code = packageCode;
    expect(normalizeCttExpressNumber(packageCode)).toBe(packageCode);
    expect(detectCarrierMatch(packageCode)).toMatchObject({ carrier: 'ctt-express', confidence: 'high' });
    expect(parseTrackingInput('Tracking number: ' + packageCode)).toMatchObject({ trackingNumber: packageCode, carrier: 'ctt-express' });
    expect(recognitionAskedCarriers(packageCode)).toEqual([]);
    const fetcher = vi.fn(async (url) => {
      expect(new URL(String(url)).searchParams.get('sc')).toBe(packageCode);
      return json(payload);
    }) as unknown as typeof fetch;
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: { step() {}, lookup() {} } });
    expect((await instance.track({ number: packageCode })).events).toHaveLength(7);
    expect(await instance.recognize!(packageCode)).toMatchObject({ known: true });
    const wrong = clone(); wrong.data.shipping_code = packageCode; wrong.data.shipping_history.item_code = OTHER + '001';
    expect(() => parseCttExpress(wrong, packageCode)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseCttExpress(fixture, packageCode)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // A package of a multi-piece shipment, asked by its own code, reads its own scans; another package's do not answer it.
    const multi = clone(); multi.data.shipping_code = packageCode; multi.data.item_count = 2;
    expect(parseCttExpress(multi, packageCode).events).toHaveLength(7);
    const sibling = clone(); sibling.data.shipping_code = packageCode; sibling.data.item_count = 2;
    sibling.data.shipping_history.item_code = NUMBER + '002';
    expect(() => parseCttExpress(sibling, packageCode)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const count of [undefined, 0, 1.5, '2']) {
      const odd = clone(); odd.data.shipping_code = packageCode; (odd.data as Record<string, unknown>).item_count = count;
      expect(() => parseCttExpress(odd, packageCode)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('keeps token errors, unbound errors and echoed empty history inconclusive', async () => {
    for (const payload of [{ error: 'Invalid token.' }, { data: null, error: { errorDescription: 'Unknown shipment' } },
      { data: { shipping_code: NUMBER, shipping_history: { item_code: null, events: [] } }, error: null }]) {
      expect(() => parseCttExpress(payload, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // The token error is the tracker's own, which it answers for every shipment: read once more, and then it stays inconclusive.
    const lapsed = vi.fn(async () => json({ error: 'Invalid token.' })) as unknown as typeof fetch;
    await expect(new CttExpressTracker({ fetcher: lapsed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate',
      reason: 'carrier_unavailable', message: 'CTT Express returned an inconclusive tracking response (invalid token)' });
    expect(lapsed).toHaveBeenCalledTimes(2);
    expect(() => parseCttExpress({ error: 'JWT Token is required.' }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate',
      reason: 'carrier_unavailable', message: 'CTT Express returned an inconclusive tracking response (missing token)' }));
    // Another error reply is not read again at once either; its description names none of its words.
    const fetcher = vi.fn(async () => json({ data: null, error: { errorDescription: 'Envío 0012345 no disponible: a@b.es' } })) as unknown as typeof fetch;
    await expect(new CttExpressTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate',
      message: 'CTT Express returned an inconclusive tracking response (carrier error)' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const grouped = { data: null, error: { errorDescription: 'Error 500: llame al +34 612 34 56 78 o 612.345.678' } };
    expect(() => parseCttExpress(grouped, NUMBER)).toThrowError('CTT Express returned an inconclusive tracking response (carrier error)');
  });

  it.each([
    ['a body that is not JSON', async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } })],
    ['a failed request', () => Promise.reject(new TypeError('fetch failed'))],
    ['a lapsed token of the tracker', async () => json({ error: 'Invalid token.' })],
    ['a missing token of the tracker', async () => json({ error: 'JWT Token is required.' })],
  ])('reads once more after %s, recording the retry', async (_name, failure) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(failure).mockResolvedValueOnce(json(fixture));
    const steps: unknown[] = [];
    const tracker = new CttExpressTracker({ fetcher, recorder: { step: (event) => { steps.push(event); }, lookup() {} } });
    await expect(tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(steps).toMatchObject([{ step: 'direct', outcome: expect.not.stringMatching(/^ok$/) }, { step: 'retry', outcome: 'ok', fallbackFrom: 'direct' }]);
  });

  it('reads an empty body twice in a row as no shipment under the number', async () => {
    // Live shape: the tracker answers a number it has no shipment under with HTTP 200 and no body.
    const empty = vi.fn<typeof fetch>(async () => new Response('', { headers: { 'Content-Type': 'application/json' } }));
    await expect(new CttExpressTracker({ fetcher: empty }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(empty).toHaveBeenCalledTimes(2);
    // Once, beside a failed request or before a history, it is no answer.
    const failed = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('', { headers: { 'Content-Type': 'application/json' } }));
    await expect(new CttExpressTracker({ fetcher: failed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    const recovered = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('')).mockResolvedValueOnce(json(fixture));
    await expect(new CttExpressTracker({ fetcher: recovered }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('reads a shipment of several packages through their codes, and calls it delivered once all are', async () => {
    const [first, second] = [`${NUMBER}001`, `${NUMBER}002`];
    const delivered = (day: string) => [...clone().data.shipping_history.events,
      { code: '2100', description: 'Entregado', type: 'STATUS', source: 'ITEM_STATUS_V2', event_date: `${day}T10:00:00Z` }];
    const asked: string[] = [];
    const tracker = (histories: Record<string, unknown[]>) => new CttExpressTracker({ fetcher: (async (url) => {
      const code = new URL(String(url)).searchParams.get('sc') ?? '';
      asked.push(code);
      // The reference's own reply holds the first package's scans.
      return json({ error: null, data: { ...fixture.data, shipping_code: code, item_count: 2,
        shipping_history: { item_code: code === NUMBER ? first : code, events: histories[code === NUMBER ? first : code] } } });
    }) });
    await expect(tracker({ [first]: delivered('2026-01-05'), [second]: fixture.data.shipping_history.events }).fetch(NUMBER))
      .resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(asked).toEqual([NUMBER, first, second]);
    await expect(tracker({ [first]: delivered('2026-01-06'), [second]: delivered('2026-01-05') }).fetch(NUMBER))
      .resolves.toMatchObject({ current_stage: 'delivered', delivered_at: '2026-01-06T10:00:00Z' });
    // The first package still on its way speaks for the shipment.
    asked.length = 0;
    await expect(tracker({ [first]: fixture.data.shipping_history.events, [second]: [] }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(asked).toEqual([NUMBER, first]);
    await expect(tracker({ [first]: delivered('2026-01-05'), [second]: [] }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('keeps an unreadable body a schema failure and reads a definite answer once', async () => {
    const unreadable = vi.fn<typeof fetch>(async () => new Response('<html></html>'));
    await expect(new CttExpressTracker({ fetcher: unreadable }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    expect(unreadable).toHaveBeenCalledTimes(2);
    const multi = vi.fn<typeof fetch>(async () => json({ ...fixture, data: { ...fixture.data, item_count: 7 } }));
    await expect(new CttExpressTracker({ fetcher: multi }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const other = vi.fn<typeof fetch>(async () => json({ ...fixture, data: { ...fixture.data, shipping_code: OTHER } }));
    await expect(new CttExpressTracker({ fetcher: other }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    expect(multi).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('requires complete bounded supported scan rows and preserves unknown codes', () => {
    for (const row of [null, {}, { ...fixture.data.shipping_history.events[0]!, type: 'PARTNER' },
      { ...fixture.data.shipping_history.events[0]!, source: 'PARTNER_STATUS' },
      { ...fixture.data.shipping_history.events[0]!, description: '' }, { ...fixture.data.shipping_history.events[0]!, code: 'invalid' }]) {
      const data = { ...fixture.data, shipping_history: { ...fixture.data.shipping_history, events: [row] } };
      expect(() => parseCttExpress({ data, error: null }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    for (const payload of [null, [], {}, { ...fixture, data: null }, { ...fixture, data: { ...fixture.data, shipping_history: [] } },
      { ...fixture, data: { ...fixture.data, shipping_history: { ...fixture.data.shipping_history, events: Array(501).fill(fixture.data.shipping_history.events[0]) } } }]) {
      expect(() => parseCttExpress(payload, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const unknown = clone();
    unknown.data.shipping_history.events.push({ ...unknown.data.shipping_history.events[0]!, code: '9999', description: 'Unmapped scan', event_date: '2026-01-05T10:00:00Z' });
    expect(parseCttExpress(unknown, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Unmapped scan' });
    expect(parseCttExpress(unknown, NUMBER).current_stage).toBeUndefined();
  });

  it('reads a delivery the recipient is to collect from the office as a failed attempt, with no estimate', () => {
    const payload = clone();
    const row = payload.data.shipping_history.events[0]!;
    payload.data.committed_delivery_datetime = '2026-01-04';
    payload.data.shipping_history.events = [
      { ...row, code: '1500', description: 'En reparto', event_date: '2026-01-03T09:00:00.004+00:00' },
      { ...row, code: '2900', description: 'Recogerán en Delegación', event_date: '2026-01-03T14:00:00.005+00:00' },
    ];
    const result = normalizeCarrierResult(parseCttExpress(payload, NUMBER));
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Recogerán en Delegación',
      last_update: '2026-01-03T14:00:00.005Z', expected_delivery: null });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['2900', 'failed_attempt'], ['1500', 'out_for_delivery']]);
  });

  it('maps older V1 source independently and does not claim completed return or failed pickup acceptance', () => {
    for (const [code, wording] of [['0600', 'Recogida fallida'], ['2500', 'En devolución']] as const) {
      const payload = clone();
      payload.data.shipping_history.events = [{ ...payload.data.shipping_history.events[0]!, code, description: wording, source: 'ITEM_STATUS_CHANGE_V1' }];
      const result = normalizeCarrierResult(parseCttExpress(payload, NUMBER));
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
      expect(result.delivered_at).toBeUndefined();
    }
  });

  it.each([
    ['1000', 'exception', 'exception'],
    ['1500', 'exception', 'exception'],
    ['2400', 'exception', 'exception'],
    ['2310', 'exception', 'exception'],
    ['2100', 'exception', 'returned'],
    ['2110', 'exception', 'returned'],
  ])('reads later scan %s as the return under way, without completing recipient delivery or promising outbound ETA', (code, status, stage) => {
    const payload = clone();
    const row = payload.data.shipping_history.events[0]!;
    payload.data.committed_delivery_datetime = '2026-01-06';
    payload.data.shipping_history.events = [
      { ...row, code: '1000', description: 'Enviado', event_date: '2026-01-01T10:00:00Z' },
      { ...row, code: '2500', description: 'En devolución', event_date: '2026-01-03T10:00:00Z' },
      { ...row, code, description: 'Later provider scan', event_date: '2026-01-04T10:00:00Z' },
    ];
    for (const events of [payload.data.shipping_history.events, [...payload.data.shipping_history.events].reverse()]) {
      const result = normalizeCarrierResult(parseCttExpress({ ...payload, data: { ...payload.data,
        shipping_history: { ...payload.data.shipping_history, events } } }, NUMBER));
      expect(result).toMatchObject({ status, current_stage: stage, last_update: '2026-01-04T10:00:00Z', expected_delivery: null });
      expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]).toMatchObject({ provider_code: code, provider_leg: 'return', stage });
      expect(result.events?.[1]).toMatchObject({ provider_code: '2500', provider_leg: 'return', stage: 'exception' });
      expect(result.events?.[2]).not.toHaveProperty('provider_leg');
    }
  });

  it.each(['', '2026-02-30T10:00:00Z', 'Clock missing'])('keeps an unresolved newest return scan in source order for clock %s', event_date => {
    const payload = clone();
    const row = payload.data.shipping_history.events[0]!;
    payload.data.shipping_history.events = [
      { ...row, code: '2100', description: 'Earlier outbound delivery', event_date: '2026-01-01T10:00:00Z' },
      { ...row, code: '2500', description: 'En devolución', event_date: '2026-01-03T10:00:00Z' },
      { ...row, code: '9999', description: 'Unknown newest return scan', event_date },
    ];
    const result = parseCttExpress(payload, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_update: null, last_status_text: 'Unknown newest return scan', expected_delivery: null });
    expect(result).not.toHaveProperty('current_stage');
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.map(event => event.provider_code)).toEqual(['9999', '2500', '2100']);
    expect(result.events?.[0]).toMatchObject({ provider_leg: 'return' });
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(result.events?.[2]).toMatchObject({ stage: 'delivered' });
    expect(result.events?.[2]).not.toHaveProperty('provider_leg');
  });

  it('establishes the return leg before removing repeated return-start scans', () => {
    const payload = clone();
    const row = { ...payload.data.shipping_history.events[0]!, code: '2500', description: 'En devolución', event_date: '2026-01-03T10:00:00Z' };
    payload.data.shipping_history.events = [row, { ...row, code: '1500', description: 'En reparto' },
      structuredClone(row), { ...row, code: '2100', description: 'Entregado', event_date: '2026-01-04T10:00:00Z' }];
    const result = parseCttExpress(payload, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(result.events?.map(event => event.provider_code)).toEqual(['2100', '2500', '1500']);
    expect(result.events?.every(event => event.provider_leg === 'return')).toBe(true);
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('orders dated scans and keeps an unresolved newest scan from yielding to older delivery', () => {
    const unsorted = clone();
    unsorted.data.shipping_history.events.reverse();
    expect(parseCttExpress(unsorted, NUMBER).last_update).toBe('2026-01-04T10:00:00Z');
    for (const rawTime of ['', '2026-01-05', '2026-02-30T10:00:00Z', '2026-01-05T10:00:00+99:00', 'Tomorrow at noon']) {
      const payload = clone();
      payload.data.shipping_history.events[0]!.code = '2100';
      payload.data.shipping_history.events.push({ ...payload.data.shipping_history.events[0]!, code: '9999', description: 'New scan', event_date: rawTime });
      const result = parseCttExpress(payload, NUMBER);
      expect(result).toMatchObject({ status: 'unknown', last_status_text: 'New scan', last_update: null });
      expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.time).toBeUndefined();
      if (rawTime) expect(result.events?.[0]!.provider_time_text).toBe(rawTime);
    }
    const wall = clone();
    wall.data.shipping_history.events.push({ ...wall.data.shipping_history.events[0]!, code: '2100', description: 'Delivery scan', event_date: '2026-01-05T10:00:00' });
    expect(parseCttExpress(wall, NUMBER)).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-05T10:00:00' });
    expect(parseCttExpress(wall, NUMBER).delivered_at).toBeUndefined();
  });

  it('uses only the latest delivery scan instant and deduplicates scans after projection', () => {
    const payload = clone();
    payload.data.shipping_history.events.push({ ...payload.data.shipping_history.events[0]!, code: '2100', description: 'Delivery scan', event_date: '2026-01-05T10:00:00+01:00' });
    payload.data.shipping_history.events.push(structuredClone(payload.data.shipping_history.events.at(-1)!));
    expect(parseCttExpress(payload, NUMBER)).toMatchObject({ status: 'delivered', delivered_at: '2026-01-05T10:00:00+01:00' });
    expect(parseCttExpress(payload, NUMBER).events).toHaveLength(8);
    payload.data.shipping_history.events.push({ ...payload.data.shipping_history.events[0]!, code: '2110', description: 'New delivery scan', event_date: 'Clock missing' });
    expect(parseCttExpress(payload, NUMBER).delivered_at).toBeUndefined();
    expect(parseCttExpress(payload, NUMBER).last_update).toBeNull();
  });

  it('keeps the newest provider position when equal-time scans repeat around another status', () => {
    const payload = clone();
    const row = { ...payload.data.shipping_history.events[0]!, event_date: '2026-01-05T10:00:00Z', code: '1500', description: 'En reparto' };
    payload.data.shipping_history.events = [row, { ...row, code: '1600', description: 'Incidencia en el reparto' }, structuredClone(row)];
    const result = parseCttExpress(payload, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(result.events?.map((event) => event.provider_code)).toEqual(['1500', '1600']);
  });

  it("places the first hub scan at the number's own agency, and a round at the centre its courier's code names", () => {
    const places = (agency: string, rows: [code: string, day: string, courier?: string][], prime?: string, ms = '500') => {
      const number = `000000${agency}0000000001`, payload = clone();
      const row = payload.data.shipping_history.events[0]!;
      Object.assign(payload.data, { shipping_code: number, prime_shipping_code: prime });
      Object.assign(payload.data.shipping_history, { item_code: `${number}001`, events: rows.map(([code, day, courier]) => ({ ...row, code,
        event_date: `2026-01-${day}T10:00:00.${ms}Z`, detail: { event_courier_code: courier ?? 'null' } })) });
      return parseCttExpress(payload, number).events?.map((event) => event.location).reverse();
    };
    const trip: [string, string, string?][] = [['0000', '01'], ['0500', '02'], ['1000', '03'], ['1500', '04', '461P0001'], ['1600', '05', '461P0001'],
      ['1000', '06'], ['1500', '07', '081U0001'], ['2100', '08', '081U0001']];
    // The sender's door, a missed one and the recipient's can be in another town than the courier's centre.
    expect(places('002903', trip)).toEqual([undefined, undefined, 'Málaga, ES', 'Riba-roja de Túria, ES', undefined, undefined, 'Sant Boi de Llobregat, ES', undefined]);
    expect(places('002903', [['0000', '01'], ['0500', '02', '280S0001'], ['0600', '03'], ['1000', '04']])).toEqual([undefined, undefined, undefined, 'Málaga, ES']);
    // A customer's own agency has no town, nor does a code the list doesn't give a centre.
    expect(places('007932', [['0000', '01'], ['1000', '02'], ['1500', '03', '990P0001']])).toEqual([undefined, undefined, undefined]);
    // A parcel from abroad enters the network anywhere, and one whose first scan is a round did not start there.
    expect(places('002903', [['3900', '01'], ['1000', '02'], ['1500', '03', '410U0001']])).toEqual([undefined, undefined, 'Sevilla, ES']);
    // A parcel for Portugal starts in Spain, unless its only hub scan is CTT Portugal's own, made on the whole second.
    expect(places('002903', [['1000', '02'], ['1500', '03']], 'RR123456785PT')).toEqual(['Málaga, ES', undefined]);
    expect(places('002903', [['1000', '02'], ['1500', '03']], 'RR123456785PT', '00')).toEqual([undefined, undefined]);
    expect(places('002903', [['1700', '01'], ['1000', '02']])).toEqual([undefined, undefined]);
  });

  it('lets a scan in a town take over the row stored without a place', () => {
    const policy = sameInstantIdentityPolicy('ctt-express', { supportsScanMatching: true });
    const stored = { stage: 'out_for_delivery', description: 'En reparto', location: '', providerCode: '1500' };
    const placed = { ...stored, location: 'Sevilla, ES' };
    expect(policy?.matches?.(placed, stored)).toBe(true);
    for (const other of [{ ...stored, location: 'Madrid, ES' }, { ...stored, providerCode: '1600' }]) expect(policy?.matches?.(placed, other)).toBe(false);
    expect(policy?.matches?.(stored, placed)).toBe(false);
  });

  it('keeps scans of one instant in the order of a reply listed newest first', () => {
    const payload = clone();
    const row = payload.data.shipping_history.events[0]!;
    payload.data.shipping_history.events = [
      { ...row, code: '2400', description: 'Nuevo reparto', event_date: '2026-01-03T12:00:00Z' },
      { ...row, code: '1600', description: 'Incidencia en el reparto', event_date: '2026-01-03T10:00:00Z' },
      { ...row, code: '1500', description: 'En reparto', event_date: '2026-01-03T10:00:00Z' },
      { ...row, code: '1000', description: 'Enviado', event_date: '2026-01-02T10:00:00Z' },
    ];
    expect(parseCttExpress(payload, NUMBER).events?.map((event) => event.provider_code)).toEqual(['2400', '1600', '1500', '1000']);
  });

  it('reads the delivery steps CTT Express relays from CTT Portugal on Lisbon\'s clock, and its own scans as given', () => {
    // CTT Portugal's own rows of the same scans are an hour after the instants CTT Express gives, to the second.
    const payload = clone();
    const [first] = payload.data.shipping_history.events;
    const scan = (code: string, description: string, event_date: string) => ({ ...first!, code, description, event_date, detail: {} });
    const read = () => parseCttExpress(payload, NUMBER).events?.map((event) => [event.provider_code, event.time, event.local_time, event.time_zone]);
    payload.data.shipping_history.events = [scan('1000', 'Enviado', '2026-10-26T11:50:16.580+00:00'),
      scan('1500', 'En reparto', '2026-10-27T08:48:10.004+00:00'), scan('2900', 'Recogerán en Delegación', '2026-10-27T14:07:36.005+00:00'),
      scan('2310', 'Disponible en Punto Collectt Express', '2026-10-27T15:18:29.008+00:00')] as typeof payload.data.shipping_history.events;
    Object.assign(payload.data, { prime_shipping_code: 'RR123456785PT' });
    expect(read()).toEqual([
      ['2310', '2026-10-27T16:18:29.008+00:00', '2026-10-27T16:18:29.008', 'Europe/Lisbon'],
      ['2900', '2026-10-27T15:07:36.005+00:00', '2026-10-27T15:07:36.005', 'Europe/Lisbon'],
      ['1500', '2026-10-27T09:48:10.004+00:00', '2026-10-27T09:48:10.004', 'Europe/Lisbon'],
      ['1000', '2026-10-26T11:50:16.580Z', undefined, undefined],
    ]);
    // A parcel CTT Express never scanned itself: its scan at the operations centre is CTT Portugal's, on a whole second.
    payload.data.shipping_history.events = [scan('0000', 'Pendiente de recepción en CTT Express', '2026-10-26T05:49:52.982+00:00'),
      scan('1000', 'Enviado', '2026-10-28T04:53:18.001+00:00')] as typeof payload.data.shipping_history.events;
    expect(read()).toEqual([['1000', '2026-10-28T05:53:18.001+00:00', '2026-10-28T05:53:18.001', 'Europe/Lisbon'],
      ['0000', '2026-10-26T05:49:52.982Z', undefined, undefined]]);
    // One of its own that falls on a whole second, beside another, stays on its own clock.
    payload.data.shipping_history.events = [scan('1000', 'Enviado', '2026-10-26T11:50:16.004+00:00'),
      scan('1000', 'Enviado', '2026-10-26T12:20:10.580+00:00')] as typeof payload.data.shipping_history.events;
    expect(read()?.map(([, time]) => time)).toEqual(['2026-10-26T12:20:10.580Z', '2026-10-26T11:50:16.004Z']);
    // In summer too: Lisbon's 14:24 is 13:24Z, which CTT Express gives as 12:24Z.
    payload.data.shipping_history.events = [scan('1500', 'En reparto', '2026-07-21T07:18:36.004+00:00'),
      scan('2100', 'Entregado', '2026-07-21T12:24:18.008+00:00')] as typeof payload.data.shipping_history.events;
    expect(parseCttExpress(payload, NUMBER)).toMatchObject({ status: 'delivered', delivered_at: '2026-07-21T14:24:18.008+01:00',
      last_update_local: '2026-07-21T14:24:18.008' });
    // Without CTT Portugal's number, CTT Express delivers the parcel itself and its scans keep their instants.
    Object.assign(payload.data, { prime_shipping_code: 'RR123456785CN' });
    expect(read()).toEqual([['2100', '2026-07-21T12:24:18.008Z', undefined, undefined], ['1500', '2026-07-21T07:18:36.004Z', undefined, undefined]]);
  });

  it('reads the round and delivery CTT Express makes in Spain of a parcel from Portugal at the instants it gives', () => {
    // Its own scans carry milliseconds; the steps it relays from CTT Portugal, on CTT Portugal's whole seconds, do not.
    const payload = clone();
    const [first] = payload.data.shipping_history.events;
    const scan = (code: string, description: string, event_date: string) => ({ ...first!, code, description, event_date, detail: {} });
    const read = () => parseCttExpress(payload, NUMBER).events?.map((event) => [event.provider_code, Date.parse(event.time!), event.local_time, event.time_zone]);
    Object.assign(payload.data, { prime_shipping_code: 'RR123456785PT' });
    payload.data.shipping_history.events = [scan('1000', 'Enviado', '2026-12-01T17:02:44.581+00:00'),
      scan('1500', 'En reparto', '2026-12-02T08:20:15.318+00:00'), scan('1600', 'Incidencia en el reparto', '2026-12-02T13:05:42.731+00:00'),
      scan('2100', 'Entregado', '2026-12-03T10:47:09.452+00:00')] as typeof payload.data.shipping_history.events;
    // In winter Madrid's wall clock is an hour ahead of the instant, and Lisbon's would show the instant's own digits.
    expect(read()).toEqual([
      ['2100', Date.parse('2026-12-03T11:47:09.452+01:00'), undefined, undefined],
      ['1600', Date.parse('2026-12-02T14:05:42.731+01:00'), undefined, undefined],
      ['1500', Date.parse('2026-12-02T09:20:15.318+01:00'), undefined, undefined],
      ['1000', Date.parse('2026-12-01T18:02:44.581+01:00'), undefined, undefined],
    ]);
    expect(parseCttExpress(payload, NUMBER)).toMatchObject({ status: 'delivered', delivered_at: '2026-12-03T10:47:09.452Z' });
    // In summer, two hours ahead.
    payload.data.shipping_history.events = [scan('1500', 'En reparto', '2026-07-14T07:42:51.226+00:00'),
      scan('2100', 'Entregado', '2026-07-14T11:09:37.904+00:00')] as typeof payload.data.shipping_history.events;
    expect(read()).toEqual([['2100', Date.parse('2026-07-14T13:09:37.904+02:00'), undefined, undefined],
      ['1500', Date.parse('2026-07-14T09:42:51.226+02:00'), undefined, undefined]]);
    // The same parcel's steps relayed from CTT Portugal on a whole second stay on Lisbon's clock.
    payload.data.shipping_history.events = [scan('1500', 'En reparto', '2026-12-02T08:20:15.004+00:00'),
      scan('2100', 'Entregado', '2026-12-02T12:31:56+00:00')] as typeof payload.data.shipping_history.events;
    expect(read()).toEqual([['2100', Date.parse('2026-12-02T13:31:56+00:00'), '2026-12-02T13:31:56', 'Europe/Lisbon'],
      ['1500', Date.parse('2026-12-02T09:20:15.004+00:00'), '2026-12-02T09:20:15.004', 'Europe/Lisbon']]);
  });

  it('skips customer service cases, stages depot holds and returns, and reads the rescheduled day, weight and first number', () => {
    const payload = clone();
    const [first] = payload.data.shipping_history.events;
    const scan = (code: string, description: string, event_date: string) => ({ ...first!, code, description, event_date, detail: {} });
    const caseRow = { type: 'MANAGEMENTS', source: 'CASE_V1', code: '71_INAT', description: 'Cambio nueva fecha de entrega', event_date: '2026-01-03T09:00:00Z',
      detail: { incident_type_code: '50_INCT', delivery_date: '2026-01-06', recipient_name: 'Jane Example', recipient_phones: ['PRIVATE_SYNTHETIC_PHONE'] } };
    payload.data.shipping_history.events = [scan('0000', 'Pendiente de recepción en CTT Express', '2026-01-01T10:00:00Z'),
      scan('0500', 'Recogido', '2026-01-01T12:00:00Z'), scan('3900', 'En tránsito internacional. Pendiente de recepción en CTT Express', '2026-01-02T08:00:00Z'),
      scan('1500', 'En reparto', '2026-01-03T08:00:00Z'), scan('1600', 'Incidencia en el reparto', '2026-01-03T12:00:00Z'), caseRow,
      scan('1700', 'Almacenado temporalmente', '2026-01-03T20:00:00Z')] as typeof payload.data.shipping_history.events;
    Object.assign(payload.data, { new_delivery_date: '2026-01-06', final_weight: 0, declared_weight: 1.25, prime_shipping_code: 'RR123456785PT' });
    const held = normalizeCarrierResult(parseCttExpress(payload, NUMBER));
    expect(held).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Almacenado temporalmente', weight_kg: 1.25,
      international_tracking_number: 'RR123456785PT', delivery_carrier: 'ctt', delivery_tracking_number: 'RR123456785PT', expected_delivery: null });
    expect(deliveryHandoff('ctt-express', NUMBER, held)).toEqual({ carrier: 'ctt', number: 'RR123456785PT', basis: 'partner' });
    expect(held.events?.map((event) => [event.provider_code, event.stage])).toEqual([['1700', 'exception'], ['1600', 'exception'],
      ['1500', 'out_for_delivery'], ['3900', 'registered'], ['0500', 'accepted'], ['0000', 'registered']]);
    expect(held.receiver_name).toBe('Jane Example');
    expect(JSON.stringify(held)).not.toContain('PRIVATE_SYNTHETIC');
    payload.data.shipping_history.events.push(scan('2400', 'Nuevo reparto', '2026-01-05T08:00:00Z'));
    // A new round planned: the parcel waits at the depot for it.
    expect(parseCttExpress(payload, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-01-06' });
    // Another post's number names no CTT Portugal leg.
    Object.assign(payload.data, { prime_shipping_code: 'RR123456785CN' });
    expect(parseCttExpress(payload, NUMBER)).toMatchObject({ international_tracking_number: 'RR123456785CN' });
    expect(parseCttExpress(payload, NUMBER).delivery_carrier).toBeUndefined();
    for (const prime of ['RR123456784PT', '0000000000000000000003', 'PRIVATE_SYNTHETIC_REFERENCE']) {
      Object.assign(payload.data, { prime_shipping_code: prime });
      const result = parseCttExpress(payload, NUMBER);
      expect([result.international_tracking_number, result.delivery_carrier, result.delivery_tracking_number]).toEqual([undefined, undefined, undefined]);
    }
    payload.data.shipping_history.events.push(scan('2700', 'Devuelto a remitente', '2026-01-08T08:00:00Z'));
    expect(parseCttExpress(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    payload.data.shipping_history.events = [caseRow] as never;
    expect(() => parseCttExpress(payload, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('gives the address of the last customer service case, else the contact\'s, else the town', () => {
    const payload = clone();
    const [first] = payload.data.shipping_history.events;
    const caseRow = (detail: Record<string, unknown>) => ({ type: 'MANAGEMENTS', source: 'CASE_V1', code: '71_INAT', description: 'Cambio nueva fecha de entrega',
      event_date: '2026-01-03T09:00:00Z', detail: { recipient_phones: ['PRIVATE_SYNTHETIC_PHONE'], recipient_email_notify_address: 'PRIVATE_SYNTHETIC_EMAIL', ...detail } });
    const read = (...details: Record<string, unknown>[]) => {
      payload.data.shipping_history.events = [first!, ...details.map(caseRow)] as never;
      return normalizeCarrierResult(parseCttExpress(payload, NUMBER));
    };
    const old = { recipient_name: 'Ana Ejemplo', recipient_address: 'CALLE INVENTADA 1', recipient_postal_code: '00001', recipient_address_2: 'VILLA EJEMPLO' };
    const result = read(old, { ...old, recipient_address: 'PLAZA INVENTADA 2' });
    expect(result).toMatchObject({ receiver_name: 'Ana Ejemplo', receiver_address: 'PLAZA INVENTADA 2\n00001 VILLA EJEMPLO' });
    expect(viewerText(result)).not.toMatch(/Ana Ejemplo|INVENTADA/);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    expect(read({ recipient_name: 'Ana Ejemplo ana@example.test VILLA EJEMPLO' }).receiver_name).toBe('Ana Ejemplo');
    // A later case about something else keeps the address of the one before.
    expect(read(old, { recipient_address: '', recipient_postal_code: '' }).receiver_address).toBe('CALLE INVENTADA 1\n00001 VILLA EJEMPLO');
    expect(read().receiver_address).toBe('CALLE EJEMPLO 1, Destination Example');
    Object.assign(payload.data, { destin_contact_info: null });
    expect(read().receiver_address).toBe('Destination Example');
    const spelled = clone();
    Object.assign(spelled.data, { destin_contact_info: null, destin_name: 'Destination Example_EX' });
    expect(normalizeCarrierResult(parseCttExpress(spelled, NUMBER)).receiver_address).toBe('Destination Example');
    const nowhere = clone();
    Object.assign(nowhere.data, { destin_contact_info: null, destin_name: null });
    expect(normalizeCarrierResult(parseCttExpress(nowhere, NUMBER))).not.toHaveProperty('receiver_address');
  });

  it('gives a delivery incident the reason the reply carries, and the stage that reason says', () => {
    const payload = clone();
    const [first] = payload.data.shipping_history.events;
    const read = (detail: Record<string, unknown>) => {
      payload.data.shipping_history.events = [{ ...first!, code: '1500', description: 'En reparto', event_date: '2026-01-03T08:00:00Z', detail: {} },
        { ...first!, code: '1600', description: 'Incidencia en el reparto', event_date: '2026-01-03T12:00:00Z', detail }] as never;
      return normalizeCarrierResult(parseCttExpress(payload, NUMBER));
    };
    const incident = (type: string, text: string) => ({ incident_type_code: type, incident_type_name: text, incident_type_desc: text });
    for (const [type, text, status, stage] of [
      ['2_INCT', 'No pudimos contactar contigo', 'exception', 'failed_attempt'],
      ['101_INCT', 'Envío programado para nuevo reparto', 'in_transit', 'in_transit'],
      ['999_INCT', 'Envío demorado por festivo local', 'in_transit', 'in_transit'],
      ['1_INCT', 'Dirección incorrecta', 'exception', 'exception'],
      ['4_INCT', 'Has rechazado el envío', 'exception', 'exception'],
      ['21_INCT', 'Documentación Incompleta', 'exception', 'exception'],
      ['102_INCT', 'Avería vehículo de distribución', 'exception', 'exception'],
    ] as const) {
      const description = `Incidencia en el reparto: ${text}`;
      const result = read(incident(type, text));
      expect(result, text).toMatchObject({ status, current_stage: stage, last_status_text: description, expected_delivery: null });
      expect(result.events?.[0], text).toMatchObject({ provider_code: '1600', description, stage });
      expect(statusMapAnswer({ carrier: 'ctt-express', providerCode: '1600', description }), text).toEqual({ kind: 'mapped', stage });
    }
    // The type decides without its text, and its short name stands in for the text.
    expect(read({ incident_type_code: '2_INCT' }).events?.[0]).toMatchObject({ description: 'Incidencia en el reparto', stage: 'failed_attempt' });
    expect(read({ incident_type_code: '1_INCT', incident_type_name: 'Dirección incorrecta' }).last_status_text).toBe('Incidencia en el reparto: Dirección incorrecta');
    // A text without its type follows the label in brackets.
    expect(read({ incident_type_desc: 'Texto sin tipo' }).events?.[0]).toMatchObject({ description: 'Incidencia en el reparto (Texto sin tipo)', stage: 'exception' });
    // What the courier wrote of the delivery is for the parcel's owner.
    payload.data.shipping_history.events = [{ ...first!, code: '2100', description: 'Entregado', event_date: '2026-01-03T12:00:00Z',
      detail: { delivery_comments: 'Entregado a la vecina del 2B' } }] as never;
    const noted = normalizeCarrierResult(parseCttExpress(payload, NUMBER));
    expect(noted).toMatchObject({ current_stage: 'delivered', delivery_note: 'Entregado a la vecina del 2B' });
    expect(viewerText(noted)).not.toContain('vecina');
    // No reason, or one the carrier leaves unfinished.
    for (const detail of [{}, incident('31_INCT', 'Envío demorado por…')]) {
      expect(read(detail).events?.[0]).toMatchObject({ description: 'Incidencia en el reparto', stage: 'exception' });
    }
  });

  it('lets an incident with its reason take over the row stored without it', () => {
    const policy = sameInstantIdentityPolicy('ctt-express', { supportsScanMatching: true });
    const stored = { stage: 'exception', description: 'Incidencia en el reparto', location: '', providerCode: '1600' };
    const reasoned = { ...stored, stage: 'failed_attempt', description: 'Incidencia en el reparto: No pudimos contactar contigo' };
    expect(policy).toMatchObject({ storedSources: ['ctt-express'], matchEachScan: true });
    expect(policy?.matches?.(reasoned, stored)).toBe(true);
    expect(policy?.matches?.({ ...reasoned, description: 'Incidencia en el reparto: Dirección incorrecta' }, reasoned)).toBe(true);
    expect(policy?.matches?.(reasoned, { ...stored, description: 'En reparto', providerCode: '1500' })).toBe(false);
    expect(policy?.matches?.(reasoned, { ...stored, providerCode: '1700' })).toBe(false);
  });

  it('retains valid current calendar estimates without inventing an instant or retaining stale promises', () => {
    const payload = clone();
    payload.data.shipping_history.events = [payload.data.shipping_history.events[1]!];
    expect(parseCttExpress(payload, NUMBER).expected_delivery).toBe('2026-01-04');
    for (const eta of ['', '2026-01-01', '2026-02-30', '2026-01-04T12:00:00Z', 'Unknown']) {
      payload.data.committed_delivery_datetime = eta;
      expect(parseCttExpress(payload, NUMBER).expected_delivery).toBeNull();
    }
    payload.data.committed_delivery_datetime = '2026-01-04';
    for (const code of ['1600', '2100', '2110', '2310', '2500', '9999']) {
      payload.data.shipping_history.events[0]!.code = code;
      expect(parseCttExpress(payload, NUMBER).expected_delivery).toBeNull();
    }
    payload.data.shipping_history.events[0]!.code = '1000';
    const held = { ...payload, data: { ...payload.data, shipping_history: { ...payload.data.shipping_history,
      events: [{ ...payload.data.shipping_history.events[0]!, detail: { incident_type_code: '21_INCT' } }] } } };
    expect(parseCttExpress(held, NUMBER).expected_delivery).toBeNull();
    payload.data.shipping_history.events[0]!.event_date = 'Unknown';
    expect(parseCttExpress(payload, NUMBER).expected_delivery).toBeNull();
  });

  it('requests the current anonymous route once, through the factory and bounded transport', async () => {
    const fetcher = vi.fn(async (url, init) => {
      expect(new URL(String(url)).href).toBe('https://wct.cttexpress.com/p_track_redis_v2.php?sc=' + NUMBER);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).get('origin')).toBe('https://shipping-tracking.production.cloud2.cttexpress.com');
      expect(new Headers(init?.headers).get('cookie')).toBeNull();
      expect(new Headers(init?.headers).get('authorization')).toBeNull();
      return json(fixture);
    }) as unknown as typeof fetch;
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: { step() {}, lookup() {} } });
    expect((await instance.track({ number: NUMBER })).current_stage).toBe('ready_for_pickup');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(instance.recognize).toBeTypeOf('function');
  });

  it('recognizes only identity-bound scans, skips unsupported numbers and preserves inconclusive failures', async () => {
    const fetcher = vi.fn(async () => json(fixture)) as unknown as typeof fetch;
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: { step() {}, lookup() {} } });
    expect(await instance.recognize!('invalid')).toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await instance.recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: '2026-01-04T10:00:00.000Z' });
    const payload = { data: { shipping_code: NUMBER, shipping_history: { item_code: null, events: [] } }, error: null };
    const empty = adapter({ fetcher: vi.fn(async () => json(payload)), trawl: null, browserExecutablePath: null, env: {}, recorder: { step() {}, lookup() {} } });
    await expect(empty.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const wrong = clone(); wrong.data.shipping_code = OTHER;
    const mismatched = adapter({ fetcher: vi.fn(async () => json(wrong)), trawl: null, browserExecutablePath: null, env: {}, recorder: { step() {}, lookup() {} } });
    await expect(mismatched.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('preserves failure kinds and rejects large bodies and malformed JSON without retrying', async () => {
    for (const [status, kind] of [[404, 'indeterminate'], [410, 'indeterminate'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const) {
      const fetcher = vi.fn(async () => new Response('unavailable', { status })) as unknown as typeof fetch;
      await expect(new CttExpressTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const broken = vi.fn(async () => new Response('<html>changed</html>')) as unknown as typeof fetch;
    await expect(new CttExpressTracker({ fetcher: broken }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    const large = vi.fn(async () => new Response(new Uint8Array(1_000_001))) as unknown as typeof fetch;
    await expect(new CttExpressTracker({ fetcher: large }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    expect(large).toHaveBeenCalledTimes(1);
  });

  it('cancels before and during retrieval and enforces the lookup budget', async () => {
    const immediate = vi.fn(async () => json(fixture)) as unknown as typeof fetch;
    const tracker = new CttExpressTracker({ fetcher: immediate });
    await expect(tracker.fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(tracker.fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const controller = new AbortController();
    const waiting = vi.fn(async (_url, init) => {
      init?.signal?.throwIfAborted();
      await new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }));
      return json(fixture);
    }) as unknown as typeof fetch;
    const active = new CttExpressTracker({ fetcher: waiting }).fetch(NUMBER, { signal: controller.signal });
    controller.abort();
    await expect(active).rejects.toMatchObject({ kind: 'transport' });
    expect(waiting).toHaveBeenCalledTimes(1);
    // The first read times out at four fifths of the budget and the retry takes the rest. A slow runner
    // can fire the first timer late enough to leave the retry nothing of a few milliseconds.
    await expect(new CttExpressTracker({ fetcher: waiting }).fetch(NUMBER, { budgetMs: 400 })).rejects.toMatchObject({ kind: 'transport' });
    expect(waiting).toHaveBeenCalledTimes(3);
  });
});

it("reads the number from both of CTT Express's tracking pages", () => {
  for (const link of ['https://www.cttexpress.com/localizador-de-envios/?sc=0082800000000000000001&button=Locate+your+shipment', 'https://shipping-tracking.production.cloud2.cttexpress.com/?sc=0082800000000000000001']) {
    expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: '0082800000000000000001', carrier: 'ctt-express' });
  }
  // The same site's other pages hold no number.
  expect(parseTrackingInput('https://www.cttexpress.com/envios/incidencias')).toMatchObject({ trackingNumber: '' });
});

it('omits recipient details from unrecognized carrier errors', () => {
  expect(() => parseCttExpress({ error: { message: 'Invalid address Example Street 12, Sample Person' } }, NUMBER))
    .toThrowError(expect.objectContaining({ reason: 'carrier_error', message: 'CTT Express returned an inconclusive tracking response (carrier error)' }));
});
