import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, JP_HOME_SERVICE } from './adapter.js';
import { normalizeJpHomeNumber, normalizeJpHomePostcode, parseJpHome, readJpHomeOrder } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// A made-up order in the shape the tracking page's script reads.
const NUMBER = 'IKEA100000001';
const POSTCODE = '75001';
const event = (date: string, code: string, label: string) => ({ date, code, label, comment: '' });
const ANNOUNCED = event('2026-12-01T09:12:00', 'ATURL1', 'Commande transmise');
const RECEIVED = event('2026-12-03T06:40:00', 'RECAGE', 'Commande reçue');
const BOOKED = event('2026-12-03T10:05:00', 'PRIRDV', 'Rendez-vous pris. Voulez-vous la modifier ?');
const LOADED = event('2026-12-05T07:15:00', 'CHALIV', 'Chargement pour livraison');
const HANDED = event('2026-12-05T10:31:00', 'LIVCFM', 'Livraison effectuée');
const ORDER = { reference: NUMBER, reference2: '', orderId: 1, clientName: 'IKEA', firstName: 'Camille', lastName: 'Exemple', status: 0,
  prepared: true, received: true, delivering: false, isPickup: false, issueType: '', prestationLabel: 'Livraison dans la pièce de votre choix',
  rdvStart: '2026-12-05T08:00:00', rdvEnd: '2026-12-05T12:00:00', proofs: [], events: [BOOKED, ANNOUNCED, RECEIVED] };
const found = (fields: Record<string, unknown> = {}) => JSON.stringify({ success: true, tracking: { ...ORDER, ...fields } });
const NOT_FOUND = '{"success":false,"message":"No delivery matches the information entered.","code":"not_found"}';
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (response: Response) => vi.fn<typeof fetch>().mockResolvedValue(response);
const parse = (fields: Record<string, unknown> = {}) => parseJpHome(readJpHomeOrder(found(fields), 200, NUMBER));

describe('JP HOME inputs', () => {
  it('takes an order number in letters and digits and the postcode without its country', () => {
    expect(normalizeJpHomeNumber(' ikea 100-000-001 ')).toBe(NUMBER);
    for (const other of ['', '123', 'ÄÖÜ12345', '9'.repeat(41)]) {
      expect(() => normalizeJpHomeNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    for (const [typed, postcode] of [[' 75001 ', '75001'], ['F-75001', '75001'], ['B-1000', '1000'], ['LU 1111', '1111'], ['1012 ab', '1012AB']] as const) {
      expect(normalizeJpHomePostcode(typed), typed).toBe(postcode);
    }
    for (const missing of [undefined, null, '', '  ']) {
      expect(() => normalizeJpHomePostcode(missing)).toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
    }
    for (const other of ['Paris', '75', '7500?']) {
      expect(() => normalizeJpHomePostcode(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('JP HOME tracking adapter', () => {
  it("asks the page's service for the order and its postcode", async () => {
    const fetcher = answering(json(found()));
    await expect(carrier(fetcher).track({ number: NUMBER, postcode: POSTCODE })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(JP_HOME_SERVICE);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ reference: NUMBER, zipcode: POSTCODE });
  });

  it('asks nothing without the postcode, so other sources answer', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads an order it does not find as inconclusive, since a wrong postcode gets that answer too', async () => {
    const fetcher = answering(json(NOT_FOUND, 404));
    await expect(carrier(fetcher).track({ number: NUMBER, postcode: POSTCODE })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps refusals, outages, redirects and changed replies apart from a missing order, without the postcode', async () => {
    const cases: [Response, string][] = [
      [new Response('', { status: 403 }), 'challenge'],
      [new Response('', { status: 302, headers: { Location: 'https://jphome.eu/' } }), 'transport'],
      [new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), 'schema'],
      [new Response('<html></html>', { status: 404, headers: { 'Content-Type': 'text/html' } }), 'schema'],
      [json('{"success":false,"message":"Invalid postal code."}', 400), 'invalid_input'],
      [json('{"code":"rest_no_route","message":"No route was found.","data":{"status":404}}', 404), 'schema'],
      [json('{"success":false,"message":"An error occurred."}'), 'schema'],
      [json('{"success":true}'), 'schema'],
      [json('not json'), 'schema'],
    ];
    for (const [response, kind] of cases) {
      const failure = await carrier(answering(response)).track({ number: NUMBER, postcode: POSTCODE }).catch((error: unknown) => error);
      expect(failure, kind).toMatchObject({ kind });
      expect(JSON.stringify(failure)).not.toContain(POSTCODE);
    }
    for (const [status, kind] of [[429, 'rate_limited'], [503, 'maintenance']] as const) {
      await expect(carrier(answering(new Response('', { status }))).track({ number: NUMBER, postcode: POSTCODE })).rejects.toMatchObject({ kind });
    }
  });

  it('takes the order its own or its additional reference names, with or without the shop before the number, and no other', () => {
    for (const fields of [{ reference: '100000001' }, { reference: 'X1', reference2: NUMBER }, { reference: 100000001 }]) {
      expect(readJpHomeOrder(found(fields), 200, NUMBER)).toMatchObject(fields);
    }
    expect(readJpHomeOrder(found(), 200, '100000001')).toMatchObject({ reference: NUMBER });
    for (const fields of [{ reference: 'IKEA100000002' }, { reference: '0000001' }, { reference: null }]) {
      expect(() => readJpHomeOrder(found(fields), 200, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('sends a read that fails to reach the service once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(json(found()));
    await expect(carrier(fetcher).track({ number: NUMBER, postcode: POSTCODE })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('JP HOME replies', () => {
  it('reads the scans newest first with their stage, the appointment, the shop and the recipient', () => {
    const result = parse();
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Rendez-vous pris.',
      last_update: '2026-12-03T10:05:00+01:00', expected_delivery: '2026-12-05 08:00–12:00', sender_name: 'IKEA', receiver_name: 'Camille Exemple',
      service_name: 'Livraison dans la pièce de votre choix' });
    expect(result.events).toEqual([
      { time: '2026-12-03T10:05:00+01:00', description: 'Rendez-vous pris.', provider_code: 'PRIRDV', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-12-03T06:40:00+01:00', description: 'Commande reçue', provider_code: 'RECAGE', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2026-12-01T09:12:00+01:00', description: 'Commande transmise', provider_code: 'ATURL1', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(viewerText(result)).not.toMatch(/Camille|Exemple/);
  });

  it('reads the round and the delivery', () => {
    expect(parse({ delivering: true, events: [LOADED, BOOKED] })).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-12-05 08:00–12:00' });
    const done = parse({ status: 1, events: [HANDED, LOADED, BOOKED] });
    expect(done).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-12-05T10:31:00+01:00', expected_delivery: null });
    expect(done.events?.map(({ stage }) => stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit']);
    // Its code alone does not deliver an order the service still has open.
    expect(parse({ events: [HANDED] }).events?.[0]?.stage).toBeUndefined();
    // Another scan of the family before the hand-over, as of a planned delivery, is no second one.
    const twice = parse({ status: 1, events: [event('2026-12-04T16:20:00', 'LIVPRV', 'Livraison planifiée'), HANDED, RECEIVED] });
    expect(twice.events?.map(({ stage }) => stage)).toEqual(['delivered', undefined, 'in_transit']);
    expect(twice.delivered_at).toBe('2026-12-05T10:31:00+01:00');
  });

  it('reads a cancellation, an issue, a notice left and a refusal as the page does', () => {
    const latest = (code: string, fields: Record<string, unknown> = {}) => parse({ events: [event('2026-12-05T11:00:00', code, 'Étape'), RECEIVED], ...fields });
    expect(latest('AARAAL')).toMatchObject({ current_stage: 'exception', expected_delivery: null });
    expect(latest('RECAVA')).toMatchObject({ current_stage: 'exception' });
    expect(latest('RECRCA', { statusAnomaly: true })).toMatchObject({ current_stage: 'in_transit' });
    expect(latest('RENAVI')).toMatchObject({ current_stage: 'failed_attempt' });
    expect(latest('IE77', { issueType: 'notice_left' })).toMatchObject({ current_stage: 'failed_attempt' });
    expect(latest('XXX', { issueType: 'cancelled' })).toMatchObject({ current_stage: 'exception' });
    expect(latest('XXX', { status: 3 })).toMatchObject({ current_stage: 'exception' });
    expect(latest('XXX', { issueType: 'status_anomaly' })).toMatchObject({ current_stage: 'exception' });
  });

  it('ends a collection with the goods taken over, not delivered', () => {
    const result = parse({ isPickup: true, status: 1, delivering: true, events: [HANDED, LOADED] });
    expect(result).toMatchObject({ current_stage: 'accepted' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.every(({ stage }) => stage === undefined)).toBe(true);
  });

  it('gives the day alone when the appointment has no hour, none that has passed, and keeps an offset as written', () => {
    expect(parse({ rdvStart: '2026-12-05T00:00:00', rdvEnd: '2026-12-05T00:00:00' }).expected_delivery).toBe('2026-12-05');
    expect(parse({ rdvStart: '', rdvEnd: '', deliveryDate: '2026-12-05T00:00:00' }).expected_delivery).toBe('2026-12-05');
    expect(parse({ rdvStart: null, tHeureDebutRDV: '2026-12-05T07:00:00Z', tHeureFinRDV: '2026-12-05T11:00:00Z', rdvEnd: null }).expected_delivery)
      .toBe('2026-12-05 08:00–12:00');
    expect(parse({ rdvStart: '2026-12-01T08:00:00', rdvEnd: '2026-12-01T12:00:00' }).expected_delivery).toBeNull();
    expect(parse({ rdvStart: '0001-01-01T00:00:00', rdvEnd: '0001-01-01T00:00:00' }).expected_delivery).toBeNull();
    expect(parse({ events: [event('2026-12-03T05:40:00Z', 'RECAGE', 'Commande reçue')] }).events?.[0]?.time).toBe('2026-12-03T05:40:00Z');
  });

  it('answers an order without scans as a summary, and refuses changed replies', () => {
    expect(parse({ events: [], received: false })).toMatchObject({ current_stage: 'registered', summary_only: true, events: [] });
    expect(parse({ events: [event('', 'RECAGE', 'Commande reçue'), event('2026-12-01T09:12:00', '', '')] }).events).toEqual([]);
    for (const events of ['x', [1], [event('hier', 'RECAGE', 'Commande reçue')]]) {
      expect(() => parse({ events })).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('answers each code statuses.json records by its stage', () => {
    for (const { code, wording, stage } of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'jp-home', providerCode: code, description: wording }), code).toEqual({ kind: 'mapped', stage });
    }
  });
});
