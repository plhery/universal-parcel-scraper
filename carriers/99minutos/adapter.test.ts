import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ninetynineLookupUrl, NinetynineTracker } from './adapter.js';
import { normalizeNinetynineNumber, parseNinetynine, parseNinetynineSummary, readNinetynineReply } from './parser.js';
import { ninetynineIncident, ninetynineStage, ninetynineWording, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '9000000001';
const COLOMBIA = '9000000002';
const ABROAD = '9000000003';
const ABSENT = '9999999999';
// A parsed fixture that tests change in place.
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
/** A value as React Router's turbo-stream writes it: a table whose objects and arrays hold their members' places. */
function stream(value: unknown): string {
  const table: unknown[] = [];
  const place = (member: unknown): number => {
    if (member === undefined) return -7;
    if (member === null) return -5;
    const index = table.push(null) - 1;
    table[index] = Array.isArray(member) ? member.map(place)
      : typeof member === 'object' ? Object.fromEntries(Object.entries(member).map(([key, inner]) => [`_${place(key)}`, place(inner)])) : member;
    return index;
  };
  place(value);
  return `${JSON.stringify(table)}\n`;
}
/** The tracker's answer of a kind, with its fields. */
const answer = (kind: string, fields: Reply = {}) => stream({ data: { kind, ...fields } });
const detail = (order: Reply = fixture('delivered-track'), history: Reply = fixture('delivered-detail'), fields: Reply = {}) =>
  answer('detail', { detail: { selectedGuide: String(order?.tracking_id), remoteOrder: order, remoteHistory: history, remoteEta: null, ...fields } });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/x-script' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const carrier = (fetcher: typeof fetch) => adapter(environment(fetcher));
/** A tracker that answers every search with this reply. */
const site = (body: () => Response = () => reply(detail())) => vi.fn<typeof fetch>().mockImplementation(async () => body());
const summary = (name: string, number: string, fields: Reply = {}) => parseNinetynineSummary(Object.assign(fixture(name), fields), number);
const rows = (result: ReturnType<typeof parseNinetynine>) => result.events!.map((event) => [event.time, event.provider_code, event.stage]);

describe('99minutos tracking adapter', () => {
  it('searches the guía once through the supplied transport, as the tracker’s form does', async () => {
    const fetcher = site();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new NinetynineTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 9000 000 001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://tracking.99minutos.com/search/${DELIVERED}.data`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', Origin: 'https://tracking.99minutos.com' } });
    expect([...(init!.body as URLSearchParams)]).toEqual([['intent', 'search'], ['guides', DELIVERED]]);
    const headers = new Headers(init!.headers);
    expect(headers.has('cookie')).toBe(false);
    expect(headers.has('authorization')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: '99minutos', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivery newest first, each row once, with its offset clock and the tracker’s wording', () => {
    const result = parseNinetynine(summary('delivered-track', DELIVERED), fixture('delivered-detail'), DELIVERED);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'El pedido fue entregado correctamente.', last_update: '2031-04-02T19:57:33Z',
      expected_delivery: null, delivered_at: '2031-04-02T19:57:33Z', signed_by: 'Example Person (Titular)',
      receiver_address: 'Avenida Inventada 99\nPueblo Ficticio', courier_name: 'Synthetic Courier',
      events: [
        { time: '2031-04-02T19:57:33Z', description: 'El pedido fue entregado correctamente.', provider_code: 'Delivery', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2031-04-02T14:10:19Z', description: 'El pedido salió de la bodega para su entrega.', provider_code: 'ToDelivery', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2031-04-02T09:31:02Z', description: 'El pedido se encuentra en la bodega.', provider_code: 'Warehouse', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2031-04-02T02:05:44Z', description: 'El pedido se encuentra en camino hacia el destino.', provider_code: 'Linehaul', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2031-04-01T23:48:09Z', description: 'El pedido se encuentra en la bodega.', provider_code: 'Warehouse', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2031-04-01T18:15:27Z', description: 'El pedido fue retirado en origen.', provider_code: 'Collected', stage: 'accepted', stage_source: 'carrier_map' },
        { time: '2031-04-01T16:40:00Z', description: 'Vamos en camino a recolectar el pedido.', provider_code: 'Collecting', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2031-04-01T15:02:11Z', description: 'Se está empacando el pedido para su envío.', provider_code: 'Created', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    // The shop's collector, the stations and their staff, the evidence, the shop's key and the origin stay behind.
    const text = JSON.stringify(result);
    for (const value of ['Synthetic Driver', 'operario', 'EXA', 'EXB', 'Ejemplo', 'hasEvidence', 'NXD']) {
      expect(text, value).not.toContain(value);
    }
  });

  it('reads the destination, the courier and who took the parcel, for the owner alone', () => {
    const history = fixture('delivered-detail');
    const result = parseNinetynine(summary('delivered-track', DELIVERED), history, DELIVERED);
    for (const value of ['Avenida Inventada', 'Synthetic Courier', 'Example Person']) expect(viewerText(result), value).not.toContain(value);
    // A parcel still on its round names its courier alone, and a delivery entered without a name nobody.
    const round = parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'ToDelivery', status: 4001, destination: { address: '' } }), history.slice(0, 8), DELIVERED);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Synthetic Courier' });
    for (const name of ['signed_by', 'receiver_address']) expect(round).not.toHaveProperty(name);
    expect(parseNinetynine(summary('delivered-track', DELIVERED), [{ ...history[8], metadata: { comment: ' | Example Person' } }], DELIVERED).signed_by).toBe('Example Person');
    for (const comment of ['', 'Titular | ', 'Entregado']) {
      const unnamed = [...history.slice(0, 6), { ...history[8], metadata: { comment } }];
      const plain = parseNinetynine(summary('delivered-track', DELIVERED), unnamed, DELIVERED);
      for (const name of ['signed_by', 'courier_name']) expect(plain, comment).not.toHaveProperty(name);
    }
  });

  it('keeps an offset other than UTC as the reply gives it, and orders equal clocks as the reply lists them', () => {
    const result = parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'Warehouse', status: 3001 }), [
      { id: 'c1', status: 'Collected', created_at: '2031-01-10T09:00:00-06:00' },
      { id: 'c2', status: 'Warehouse', created_at: '2031-01-10T15:00:00Z' },
      { id: 'c3', status: 'Linehaul', created_at: '2031-01-10T15:00:00.000Z' },
    ], DELIVERED);
    expect(rows(result)).toEqual([
      ['2031-01-10T15:00:00Z', 'Linehaul', 'in_transit'],
      ['2031-01-10T15:00:00Z', 'Warehouse', 'in_transit'],
      ['2031-01-10T09:00:00-06:00', 'Collected', 'accepted'],
    ]);
    // The summary's status decides, whatever the newest row says.
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'El pedido se encuentra en la bodega.' });
  });

  it('lists a failed attempt in Colombia and gives the estimate its day in Bogotá', () => {
    const result = parseNinetynine(summary('colombia-track', COLOMBIA), fixture('colombia-detail'), COLOMBIA);
    expect(result).toMatchObject({
      status: 'exception', current_stage: 'failed_attempt', last_status_text: 'No fue posible entregar el pedido en el intento más reciente.',
      last_update: '2031-07-08T21:02:33Z', expected_delivery: '2031-07-08',
    });
    expect(rows(result).map(([, code]) => code)).toEqual(['UnsuccessfulDelivery', 'ToDelivery', 'Linehaul', 'Warehouse', 'Collected', 'Created']);
    expect(result).not.toHaveProperty('delivered_at');
    expect(JSON.stringify(result)).not.toContain('Cliente ausente');
  });

  it('gives an estimate only on the way to the recipient, never older than the newest row', () => {
    const history = fixture('colombia-detail');
    const day = (fields: Reply, listed: unknown = history) => parseNinetynine(summary('colombia-track', COLOMBIA, fields), listed, COLOMBIA).expected_delivery;
    expect(day({ status_web: 'Linehaul', status: 3004 })).toBe('2031-07-08');
    expect(day({ status_web: 'ToDelivery', status: 4001 })).toBe('2031-07-08');
    expect(day({ status_web: 'Linehaul', status: 3004 }, [])).toBe('2031-07-08');
    for (const fields of [{ status_web: 'Delivery', status: 4002 }, { status_web: 'ToReturn', status: 5001 }, { status_web: 'Collected', status: 2003 },
      { status_web: 'Linehaul', status: 8002 }, { status_web: 'Linehaul', country: 'CHL' }, { status_web: 'Linehaul', country: 'PER' },
      { status_web: 'Linehaul', eta: null }, { status_web: 'Linehaul', eta: '2031-07-07T12:00:00Z' }]) {
      expect(day(fields), JSON.stringify(fields)).toBeNull();
    }
    // Mexico's day is the carrier's home zone's.
    expect(parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'Linehaul', eta: '2031-04-03T05:30:00Z' }), [], DELIVERED).expected_delivery)
      .toBe('2031-04-02');
    expect(() => summary('colombia-track', COLOMBIA, { eta: '2031-07-09 03:00:00' })).toThrow('without an offset');
  });

  it('reads a summary without history, an incident code and a status name the map does not know', () => {
    expect(parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'Linehaul', status: 3004 }), [], DELIVERED)).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'El pedido se encuentra en camino hacia el destino.', provider_code: 'Linehaul', summary_only: true,
      last_update: null, expected_delivery: '2031-04-02', receiver_address: 'Avenida Inventada 99\nPueblo Ficticio', events: [],
    });
    const incident = parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'Warehouse', status: 8006 }), fixture('delivered-detail').slice(0, 4), DELIVERED);
    expect(incident).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null,
      last_status_text: 'Estamos dando seguimiento a una incidencia con el pedido.' });
    expect(parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'NotShowIncidence', status: 7101 }), [
      { id: 'd1', status: 'NotShowIncidence', created_at: '2031-04-01T15:00:00Z' }], DELIVERED)).toMatchObject({
      current_stage: 'exception', last_status_text: 'Estamos dando seguimiento a una incidencia con el pedido.',
      events: [{ provider_code: 'NotShowIncidence', stage: 'exception', description: 'Estamos dando seguimiento a una incidencia con el pedido.' }] });
    // A new name keeps its own word and the newest known row's stage.
    const unknown = parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'SyntheticStatus', status: 9999 }), [
      { id: 'e1', status: 'Collected', created_at: '2031-04-01T15:00:00Z' }, { id: 'e2', status: 'SyntheticStatus', created_at: '2031-04-01T16:00:00Z' }], DELIVERED);
    expect(unknown).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'SyntheticStatus' });
    expect(unknown.events![0]).toEqual({ time: '2031-04-01T16:00:00Z', description: 'SyntheticStatus', provider_code: 'SyntheticStatus' });
    expect(parseNinetynine(summary('delivered-track', DELIVERED, { status_web: 'SyntheticStatus' }), [], DELIVERED))
      .toMatchObject({ status: 'unknown', provider_code: 'SyntheticStatus', summary_only: true });
  });

  it('hands an international shipment to UPS by its own number', async () => {
    await expect(carrier(site(() => reply(detail(fixture('international-track'), null)))).track({ number: ABROAD })).resolves.toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'El pedido se encuentra en camino hacia el destino.', provider_code: 'Linehaul', summary_only: true,
      last_update: null, expected_delivery: null, delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784', events: [],
    });
    // A key that is no UPS number hands nothing over; a domestic shipment's key is never read.
    for (const fields of [{ internal_key: '1Z999AA10123456785' }, { internal_key: 'EXA-000-003' }, { delivery_type: 'NXD', internal_key: '1Z999AA10123456784' }]) {
      const result = parseNinetynine(summary('international-track', ABROAD, fields), [], ABROAD);
      expect(result, JSON.stringify(fields)).not.toHaveProperty('delivery_carrier');
      expect(JSON.stringify(result)).not.toContain('1Z999');
    }
  });

  it('binds every reply to the whole guía and rejects replies it cannot read', async () => {
    expect(readNinetynineReply(detail(), DELIVERED).order).toMatchObject({ tracking_id: Number(DELIVERED) });
    // The page falls back on the record's own id, which the record is checked by.
    expect(() => readNinetynineReply(detail(undefined, undefined, { selectedGuide: null }), DELIVERED)).not.toThrow();
    const kindOf = (body: string) => {
      try { readNinetynineReply(body, DELIVERED); } catch (error) { return (error as { kind?: string }).kind; }
      return 'read';
    };
    for (const body of [detail(undefined, undefined, { selectedGuide: '9000000004' }), detail(undefined, undefined, { remoteOrder: null }),
      answer('error', { message: 'Synthetic failure' }), answer('multiple', { results: [] })]) expect(kindOf(body), body).toBe('indeterminate');
    for (const body of [answer('synthetic'), answer('detail'), answer('detail', { detail: null }), stream({ error: 'Synthetic failure' }), stream(null), '[]', '[1]']) {
      expect(kindOf(body), body).toBe('schema');
    }
    for (const fields of [{ tracking_id: 9000000004 }, { tracking_id: null }, { tracking_id: 90000000010 }]) {
      expect(() => summary('delivered-track', DELIVERED, fields), JSON.stringify(fields)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const fields of [{ status_web: null }, { status_web: 4 }, { status: '4002' }, { eta: 5 }, { country: {} }]) {
      expect(() => summary('delivered-track', DELIVERED, fields), JSON.stringify(fields)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const parsed = summary('delivered-track', DELIVERED);
    for (const history of [{}, null, [null], [{ status: 'Created' }], [{ status: 'Created', created_at: '2031-04-01 15:02:11' }], [{ created_at: '2031-04-01T15:02:11Z' }],
      Array.from({ length: 501 }, () => ({ status: 'Created', created_at: '2031-04-01T15:02:11Z' }))]) {
      expect(() => parseNinetynine(parsed, history, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const swapped = site(() => reply(detail(fixture('colombia-track'), fixture('colombia-detail'), { selectedGuide: DELIVERED })));
    await expect(carrier(swapped).recognize!(DELIVERED)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('takes guías of seven to ten digits only, without a request', async () => {
    expect(normalizeNinetynineNumber(' 9000-000-001 ')).toBe(DELIVERED);
    expect(normalizeNinetynineNumber('1234567')).toBe('1234567');
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '123456', '01234567', '12345678901', '99MEX0000001', 'MX000000001', '9000000001A', 'ZZ00000000', ` ${'9'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number), number).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads the search’s own answer as unknown and recognizes a known guía, from plain HTTP', async () => {
    const absent = site(() => reply(answer('not-found')));
    await expect(carrier(absent).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(absent).recognize!(ABSENT)).resolves.toEqual({ known: false });
    expect(absent).toHaveBeenCalledTimes(2);
    await expect(carrier(site()).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2031-04-02T19:57:33.000Z', finished: true });
  });

  it('asks for the recipient’s details where the tracker does', async () => {
    const validate = site(() => reply(answer('validate', { concern: DELIVERED })));
    await expect(carrier(validate).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'input_required', field: 'recipient verification' });
    expect(validate).toHaveBeenCalledTimes(1);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [400, 'transport'], [500, 'indeterminate'], [503, 'maintenance'], [404, 'transport'], [401, 'challenge'], [302, 'transport']] as const)(
    'keeps a search answered with HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = site(() => status === 302 ? new Response(null, { status, headers: { Location: '/' } }) : reply('', status));
      await expect(carrier(fetcher).track({ number: ABSENT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(ABSENT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('keeps challenges, pages and oversized replies apart from missing shipments', async () => {
    const challenge = site(() => reply('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>'));
    await expect(carrier(challenge).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'challenge' });
    for (const body of ['', '<html><head><title>99minutos - Rastreo</title></head><body><div id="root"></div></body></html>', '[{"status":']) {
      await expect(carrier(site(() => reply(body))).track({ number: ABSENT }), body).rejects.toMatchObject({ kind: 'schema' });
    }
    const large = site(() => new Response(new Uint8Array(1_100_000)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = site();
    flaky.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = site();
    await expect(carrier(immediate).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) }))
      .rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a guía to the adapter when the caller names 99minutos, which detection never offers', async () => {
    for (const number of [DELIVERED, '900000001', '1234567']) {
      expect(detectCarrierMatch(number)?.carrier).not.toBe('99minutos');
      expect(recognitionAskedCarriers(number)).not.toContain('99minutos');
    }
    for (const link of [`https://tracking.99minutos.com/search/${DELIVERED}`, `https://rastreo.99minutos.com/search/${DELIVERED}/`, `https://99minutos.com/tracking/${DELIVERED}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: '99minutos', source: 'link' });
    }
    const fetcher = site();
    const tracked = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: '99minutos' }, { budgetMs: 3000 });
    expect(tracked).toMatchObject({ carrier: '99minutos', source: '99minutos', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url) === ninetynineLookupUrl(DELIVERED))).toBe(true);
  });
});

describe('99minutos status vocabulary', () => {
  it('records every status name the map knows with the stage and wording it gives', () => {
    const recorded = new Set<string>();
    for (const entry of statuses.entries) {
      recorded.add(entry.code);
      const wording = normalizeStatusWording(entry.wording);
      expect(statusMap.stage(entry.code, wording), entry.code).toBe(entry.stage);
      expect(ninetynineWording(entry.code), entry.code).toBe(entry.wording);
      expect(statusMapAnswer({ carrier: '99minutos', providerCode: entry.code, description: wording }), entry.code)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    for (const code of ['CustomClearanceConfirmed', 'CustomClearanceInProgress', 'CustomClearanceReleased', 'CustomClearanceHandedOver',
      'CustomClearanceException', 'FulfillmentConfirmed', 'FulfillmentInProgress', 'FulfillmentReleased', 'FulfillmentException', 'Draft', 'Created', 'Collecting', 'UnsuccessfulCollect', 'Collected', 'Warehouse', 'Linehaul', 'ToDelivery', 'Delivery',
      'ToReturn', 'Return', 'UnsuccessfulDelivery', 'ToP99', 'P99', 'Cancelled', 'TheftOrLoss', 'Damaged', 'NotShowIncidence']) {
      expect(recorded.has(code), code).toBe(true);
    }
    for (const code of ['constructor', 'toString', 'delivery', 'DELIVERED', '4002']) {
      expect(ninetynineStage(code), code).toBeUndefined();
      expect(ninetynineWording(code), code).toBeUndefined();
    }
    expect([8001, 8002, 8003, 8004, 8006].every(ninetynineIncident)).toBe(true);
    expect([8005, 4002, '8001', null].some(ninetynineIncident)).toBe(false);
    expect(statusMapAnswer({ carrier: '99minutos', providerCode: null, description: 'el pedido fue entregado correctamente.' })).toEqual({ kind: 'unknown' });
  });
});
