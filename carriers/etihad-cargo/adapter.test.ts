import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, ETIHAD_API_URL, etihadPageUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { etihadWaybill, parseEtihad } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const SAMPLE = etihadWaybill(numbers.records[0]!.number);
const delivered = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8')) as unknown;
const WAYBILL = '60712345675';
const UNKNOWN = { apiErrors: [{ type: 'error', code: '2002', source: 'EYCargo Track-N-Trace', message: 'No records found' }] };

const segment = (status: string, statusCode: string, airportCode: string, eventDate: string, eventTime: string, numPieces = '4', more: object = {}) =>
  ({ status, statusCode, airportCode, eventDate, eventTime, numPieces, ...more });
/** A made-up waybill of four pieces in the tracker's shape, its milestones newest first. */
const shipment = (segments: unknown, line: unknown = [], more: object = {}) => ({ response: { awb: { num: '607-12345675', pieces: '4', weight: '80.5',
  unitMeasurements: { weightUnit: 'K' }, routing: { line }, segments: { segment: segments }, ...more } } });
const accepted = segment('RCS', 'Received from Shipper / Agent', 'DEL', '01-Dec-2026', '09:00');
const departed = segment('DEP', 'Shipment Departed', 'DEL', '02-Dec-2026', '04:30', '4', { flightNum: 'EY0219' });
const notified = segment('NFD', 'Notified for Delivery', 'LHR', '03-Dec-2026', '13:00');

function harness(reply: unknown, status = 200, page: object = {}, submitted?: string) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const { url, captureResponses } = JSON.parse(String(init?.body)) as { url: string; captureResponses: string[] };
    return new Response(JSON.stringify({ url, html: '', statusCode: 200, tier: 3, cookies: [], timings: [], capturedResponses: reply === undefined ? [] : [{
      url: captureResponses[0], status, trackingNumberSubmitted: submitted ?? url.slice(-11), headers: {}, body: reply === null ? null : JSON.stringify(reply) }], ...page }),
    { headers: { 'content-type': 'application/json' } });
  });
  return { fetcher, tracker: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') }) };
}

describe('Etihad Cargo air waybills', () => {
  it('reads a delivered waybill on its stations\' clocks', () => {
    const result = parseEtihad(delivered, SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-09-11T15:56:00', weight_kg: 1260, service_name: 'Specialized Commodities' });
    expect(result).not.toHaveProperty('planned_events');
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2026-09-11T15:56:00', 'Delivered', 'LHR', 'DLV', 'delivered'],
      ['2026-09-11T13:01:00', 'Notified for Delivery', 'LHR', 'NFD', 'ready_for_pickup'],
      ['2026-09-11T12:58:00', 'Shipment Received from Flight EY0063', 'LHR', 'RCF', 'in_transit'],
      ['2026-09-11T12:36:00', 'Shipment Arrived on flight EY0063', 'LHR', 'ARR', 'in_transit'],
      ['2026-09-11T12:24:00', 'Notified for Delivery', 'LHR', 'NFD', 'ready_for_pickup'],
      ['2026-09-11T08:01:00', 'Shipment Departed on flight EY0063', 'AUH', 'DEP', 'in_transit'],
      ['2026-09-10T19:33:00', 'Shipment Booked for flight EY0219', 'DEL', 'BKD', 'in_transit'],
      ['2026-09-10T19:33:00', 'Shipment Booked for flight EY0063', 'DEL', 'BKD', 'in_transit'],
      ['2026-09-10T09:41:00', 'Shipment Received from Flight EY0219', 'AUH', 'RCF', 'in_transit'],
      ['2026-09-10T08:27:00', 'Shipment Arrived on flight EY0219', 'AUH', 'ARR', 'in_transit'],
      ['2026-09-10T06:28:00', 'Shipment Departed on flight EY0219', 'DEL', 'DEP', 'in_transit'],
      ['2026-09-10T02:34:00', 'Received from Shipper / Agent', 'DEL', 'RCS', 'accepted'],
      ['2026-09-10T02:34:00', 'Freight on Hand', 'DEL', 'FOH', 'accepted'],
      ['2026-09-08T10:15:00', 'Shipment Booked for flight EY0217', 'DEL', 'BKD', 'registered'],
      ['2026-09-02T10:27:00', 'Shipment Booked for flight EY0217', 'DEL', 'BKD', 'registered'],
      ['2026-09-02T10:27:00', 'Shipment Booked for flight EY0067', 'DEL', 'BKD', 'registered'],
    ]);
  });

  it('puts a milestone where the reply says its airport is', () => {
    const point = { latitude: 51.4706, longitude: -0.4619 };
    expect(parseEtihad(delivered, SAMPLE).events!.map((event) => event.point)).toEqual([
      ...Array(5).fill(point), { latitude: 24.4384, longitude: 54.625 },
      ...Array(2).fill({ latitude: 28.5665, longitude: 77.1031 }), ...Array(2).fill({ latitude: 24.4384, longitude: 54.625 }),
      ...Array(6).fill({ latitude: 28.5665, longitude: 77.1031 }),
    ]);
    // A planned flight names its airports too. One without a position, or with an empty one, gives none.
    const line = { flightOrigin: 'AUH', flightDest: 'LHR', originLat: '0', originLong: '0', destLat: '51.470600', destLong: '-0.461941' };
    const transfer = segment('RCF', 'Shipment Received from Flight', 'AUH', '02-Dec-2026', '09:00');
    expect(parseEtihad(shipment([notified, transfer, accepted], line), WAYBILL).events!.map((event) => event.point)).toEqual([point, undefined, undefined]);
  });

  it('gives the flights still to come while the goods travel', () => {
    const line = [{ flightNum: 'EY0219', flightOrigin: 'DEL', flightDest: 'AUH', departureDate: '02-Dec-2026', departureTime: '04:30', typeOfDepartureTime: 'A' },
      { flightNum: 'EY0063', flightOrigin: 'AUH', flightDest: 'LHR', departureDate: '03-Dec-2026', departureTime: '08:00', typeOfDepartureTime: 'S' }];
    const planned = [{ local_time: '2026-12-03T08:00:00', description: 'Flight EY0063 to LHR', location: 'AUH', stage: 'in_transit' }];
    expect(parseEtihad(shipment([departed, accepted], line), WAYBILL)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', weight_kg: 80.5, planned_events: planned });
    expect(parseEtihad(shipment(accepted, line[1]), WAYBILL)).toMatchObject({ current_stage: 'accepted', planned_events: planned });
    expect(parseEtihad(shipment([notified, departed, accepted], line), WAYBILL)).not.toHaveProperty('planned_events');
  });

  it('delivers a waybill once every piece is, and leaves the stage of a discrepancy as it was', () => {
    const part = (count: string, time: string) => segment('DLV', 'Delivered', 'LHR', '03-Dec-2026', time, count);
    expect(parseEtihad(shipment([part('3', '15:00'), notified, departed, accepted]), WAYBILL)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Delivered' });
    expect(parseEtihad(shipment([part('1', '16:00'), part('3', '15:00'), notified, departed, accepted]), WAYBILL)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseEtihad(shipment([segment('DIS', 'Discrepancy', 'AUH', '02-Dec-2026', '09:00'), departed, accepted]), WAYBILL))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Discrepancy' });
  });

  it('keeps another waybill\'s reply, an empty history and an unreadable one apart', () => {
    expect(() => parseEtihad(delivered, WAYBILL)).toThrow(IndeterminateError);
    for (const empty of [[], '', null]) expect(() => parseEtihad(shipment(empty), WAYBILL)).toThrow(NoHistoryError);
    for (const reply of [null, {}, [], { response: {} }, { response: { awb: {} } }, shipment('none'), shipment([null]), shipment([{ ...accepted, status: '' }]),
      shipment([{ ...accepted, eventDate: '31-Feb-2026' }]), shipment([{ ...accepted, eventTime: '' }])]) {
      expect(() => parseEtihad(reply, WAYBILL), JSON.stringify(reply)?.slice(0, 80)).toThrow(SchemaError);
    }
  });

  it('asks the browser service for the whole waybill, and turns away another airline\'s', async () => {
    const h = harness(delivered);
    for (const raw of [numbers.records[0]!.number, SAMPLE]) await expect(h.tracker.track({ number: raw })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: etihadPageUrl(SAMPLE), skipHttp: true, captureResponses: [ETIHAD_API_URL] });
    h.fetcher.mockClear();
    for (const raw of ['160-12345675', '607-12345676', '12345675', '6071234567', '']) await expect(h.tracker.track({ number: raw }), raw).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it('keeps an unknown waybill, a refusal and an outage apart', async () => {
    const cases: [ReturnType<typeof harness>, object][] = [
      [harness(UNKNOWN, 400), { kind: 'not_found' }],
      [harness({ apiErrors: [{ code: '1001', message: 'Invalid request' }] }, 400), { status: 400 }],
      [harness(null, 403), { kind: 'challenge' }], [harness(null, 429), { kind: 'rate_limited' }], [harness(null, 503), { kind: 'maintenance', status: 503 }],
      [harness(undefined), { kind: 'challenge', reason: 'verification_unfinished' }], [harness(undefined, 200, { statusCode: 403 }), { kind: 'challenge' }],
      [harness(delivered, 200, { url: 'https://www.etihadcargo.com/en' }), { kind: 'schema' }], [harness(delivered, 200, {}, SAMPLE), { kind: 'schema' }],
      [harness('nope'), { kind: 'schema' }],
    ];
    for (const [{ tracker }, expected] of cases) await expect(tracker.track({ number: WAYBILL }), JSON.stringify(expected)).rejects.toMatchObject(expected);
    await expect(harness({ apiErrors: [] }, 400).tracker.track({ number: WAYBILL })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('recognizes a waybill through the browser alone, and suggests the airline for its prefix', async () => {
    await expect(harness(delivered).tracker.recognizeWithBrowser!(SAMPLE)).resolves.toMatchObject({ known: true });
    await expect(harness(UNKNOWN, 400).tracker.recognizeWithBrowser!(WAYBILL)).resolves.toMatchObject({ known: false });
    expect(detectCarrierMatch(WAYBILL)).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['etihad-cargo']) });
  });

  it('reads its number from the address of its page', () => {
    for (const written of ['607-12345675', WAYBILL]) {
      expect(parseTrackingInput(etihadPageUrl(written))).toMatchObject({ carrier: 'etihad-cargo', trackingNumber: written });
    }
  });

  it('maps every status it stages', () => {
    for (const entry of statuses.entries.filter(({ stage }) => stage)) {
      expect(statusMapAnswer({ carrier: 'etihad-cargo', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});
