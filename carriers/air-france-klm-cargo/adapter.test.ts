import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { IndeterminateError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, airFranceKlmApiUrl, airFranceKlmPageUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { airFranceKlmWaybill, parseAirFranceKlm } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const SAMPLE = airFranceKlmWaybill(numbers.records[0]!.number);
const split = JSON.parse(readFileSync(new URL('./fixtures/split.json', import.meta.url), 'utf8')) as unknown;
const WAYBILL = '07412345675';

const at = (day: number, hour: number, totalSeconds = 3600, minute = 0) =>
  ({ dateTime: { date: { year: 2026, month: 12, day }, time: { hour, minute, second: 0, nano: 0 } }, offset: { totalSeconds } });
const milestone = (eventCode: string, eventLocation: string, eventActualTime?: unknown, totalPieceCount = 4, more: object = {}) =>
  ({ eventCode, eventLocation, eventActualTime, totalPieceCount, ...more });
/** A made-up waybill of four pieces in the tracker's shape. */
const shipment = (events: object[], more: object = {}, details: object = {}) => [{
  shipment: { airWaybillNumber: '074-12345675', estimatedPickupTime: at(5, 14, 19_800), ...details },
  shipmentCharacteristics: { totalPieceCount: 4, totalGrossWeight: { value: 80.5, unit: 'KG' } }, milestones: { events }, ...more }];
const booked = milestone('BKG', 'AMS', at(1, 9)), accepted = milestone('RCS', 'AMS', at(2, 9)), departed = milestone('DEP', 'AMS', at(3, 9), 4, { transportIdentifier: 'KL0871' });

function harness(reply: unknown, status = 200, page: object = {}) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const { url, captureResponses } = JSON.parse(String(init?.body)) as { url: string; captureResponses: string[] };
    return new Response(JSON.stringify({ url, html: '', statusCode: 200, tier: 3, cookies: [], timings: [], capturedResponses: reply === undefined ? [] : [{
      url: captureResponses[0], status, trackingNumberSubmitted: captureResponses[0]!.slice(-11), headers: {}, body: reply === null ? null : JSON.stringify(reply) }], ...page }),
    { headers: { 'content-type': 'application/json' } });
  });
  return { fetcher, tracker: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') }) };
}

describe('Air France KLM Martinair Cargo air waybills', () => {
  it('reads a waybill flown in parts by its instants, until its pieces can be picked up', () => {
    const result = parseAirFranceKlm(split, SAMPLE);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Ready to be picked up',
      last_update: '2026-10-12T06:15:00+05:30', weight_kg: 1900, service_name: 'GENERAL',
      pickup_point: 'Room no 218 Export Building ,gate no 3 cargo Terminal ,IGI Airport\n110037 New Delhi' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result).not.toHaveProperty('planned_events');
    expect(result.expected_delivery ?? null).toBeNull();
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2026-10-12T06:15:00+05:30', 'Ready to be picked up', 'DEL', 'NFD', 'ready_for_pickup'],
      ['2026-10-12T04:38:00+05:30', 'Received from flight KL0871', 'DEL', 'RCF', 'in_transit'],
      ['2026-10-12T01:59:00+05:30', 'Arrived from flight KL0871', 'DEL', 'ARR', 'in_transit'],
      ['2026-10-11T14:50:00+02:00', 'Departed on flight KL0871', 'AMS', 'DEP', 'in_transit'],
      ['2026-10-10T11:22:00+02:00', 'Received from flight KL8382', 'AMS', 'RCF', 'in_transit'],
      ['2026-10-10T09:14:00+02:00', 'Arrived from flight KL8382', 'AMS', 'ARR', 'in_transit'],
      ['2026-10-10T07:21:00+02:00', 'Received from flight KL8374', 'AMS', 'RCF', 'in_transit'],
      ['2026-10-10T01:03:00+02:00', 'Departed on flight KL8382', 'FRA', 'DEP', 'in_transit'],
      ['2026-10-09T22:00:00+02:00', 'Departed on flight KL8374', 'FRA', 'DEP', 'in_transit'],
      ['2026-10-09T04:24:00+02:00', 'Arrived from flight KL8374', 'AMS', 'ARR', 'in_transit'],
      ['2026-10-08T12:17:00+02:00', 'Accepted', 'FRA', 'RCS', 'accepted'],
      ['2026-10-08T10:52:00+02:00', 'On hand', 'FRA', 'FOH', 'accepted'],
      ['2026-10-07T16:29:00+02:00', 'Customer FWB processed', 'FRA', 'FWB', 'registered'],
      ['2026-10-06T16:07:05+02:00', 'Booked', 'FRA', 'BKG', 'registered'],
    ]);
  });

  it('gives the estimated pickup and the flights still to come while the goods travel', () => {
    const flightPlan = { segmentDetails: [
      { departureLocation: 'AMS', arrivalLocation: 'DEL', transportIdentifier: 'KL0871', transportScheduledDepartureTime: at(3, 8), transportActualDepartureTime: at(3, 9) },
      { departureLocation: 'DEL', arrivalLocation: 'BOM', transportIdentifier: 'KL9871', transportScheduledDepartureTime: at(4, 20, 19_800) },
    ] };
    const result = parseAirFranceKlm(shipment([booked, accepted, departed, milestone('DLV', 'BOM')], { flightPlan }), WAYBILL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-12-03T09:00:00+01:00', weight_kg: 80.5,
      expected_delivery: '2026-12-05T14:00:00+05:30',
      planned_events: [{ time: '2026-12-04T20:00:00+05:30', description: 'Flight KL9871 to BOM', location: 'DEL', stage: 'in_transit' }] });
    expect(result).not.toHaveProperty('pickup_point');
    expect(result.events).toHaveLength(3);
  });

  it('delivers a waybill once every piece is, and keeps a booking made on the way in transit', () => {
    const arrived = milestone('NFD', 'DEL', at(4, 9, 19_800));
    const part = [booked, accepted, departed, milestone('BKG', 'AMS', at(3, 10)), arrived, milestone('DLV', 'DEL', at(4, 12, 19_800), 3)];
    expect(parseAirFranceKlm(shipment(part.slice(0, 4)), WAYBILL)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Booked' });
    expect(parseAirFranceKlm(shipment(part), WAYBILL)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Delivered' });
    expect(parseAirFranceKlm(shipment([...part, milestone('DLV', 'DEL', at(5, 12, 19_800), 1)]), WAYBILL))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-12-05T12:00:00+05:30' });
  });

  it('words a discrepancy as the page does and leaves the stage as it was', () => {
    const missing = parseAirFranceKlm(shipment([accepted, departed, milestone('DIS', 'DEL', at(4, 9, 19_800), 1, { discrepancyCode: 'MSCA' }), milestone('XYZ', 'DEL', at(4, 10, 19_800))]), WAYBILL);
    expect(missing).toMatchObject({ current_stage: 'in_transit' });
    expect(missing.events!.slice(0, 2).map((event) => [event.description, event.provider_code, event.stage])).toEqual([['XYZ', 'XYZ', undefined], ['Pieces reported missing cargo', 'MSCA', undefined]]);
  });

  it('leaves out the warehouse of goods trucked to the consignee', () => {
    const myCargoPickup = { directTruckDelivery: true, pickUpStationDetails: { pickUpAddress: { streetLine1: 'Sample Road 1', postalCode: '1000', city: 'Sample City' } } };
    expect(parseAirFranceKlm(shipment([accepted, milestone('DLV', 'DEL', at(4, 9))], { myCargoPickup }), WAYBILL)).not.toHaveProperty('pickup_point');
  });

  it('keeps another waybill\'s reply and an unreadable one apart', () => {
    expect(() => parseAirFranceKlm(split, WAYBILL)).toThrow(IndeterminateError);
    for (const reply of [null, {}, [], [{}], [...shipment([accepted]), ...shipment([accepted])], shipment([]), shipment([milestone('RCS', 'AMS')]),
      shipment([milestone('RCS', 'AMS', at(32, 9))]), shipment([milestone('RCS', 'AMS', { dateTime: {} })]), shipment([milestone('', 'AMS', at(2, 9))])]) {
      expect(() => parseAirFranceKlm(reply, WAYBILL), JSON.stringify(reply)?.slice(0, 80)).toThrow(SchemaError);
    }
  });

  it('asks the browser service for the whole waybill, and turns away another airline\'s', async () => {
    const h = harness(split);
    for (const raw of [numbers.records[0]!.number, SAMPLE]) await expect(h.tracker.track({ number: raw })).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: airFranceKlmPageUrl(SAMPLE), skipHttp: true, captureResponses: [airFranceKlmApiUrl(SAMPLE)] });
    h.fetcher.mockClear();
    for (const raw of ['160-12345675', '074-12345676', '12345675', '0741234567', '']) await expect(h.tracker.track({ number: raw }), raw).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it('keeps no information, a refusal and an outage apart', async () => {
    const cases: [ReturnType<typeof harness>, object][] = [
      [harness(null, 412), { kind: 'not_found' }], [harness(null, 404), { kind: 'not_found' }],
      [harness(null, 403), { kind: 'challenge' }], [harness(null, 429), { kind: 'rate_limited' }], [harness(null, 503), { kind: 'maintenance', status: 503 }],
      [harness(undefined), { kind: 'challenge', reason: 'verification_unfinished' }], [harness(undefined, 200, { statusCode: 403 }), { kind: 'challenge' }],
      [harness(split, 200, { url: 'https://www.afklcargo.com/mycargo/home' }), { kind: 'schema' }], [harness('nope'), { kind: 'schema' }],
    ];
    for (const [{ tracker }, expected] of cases) await expect(tracker.track({ number: WAYBILL }), JSON.stringify(expected)).rejects.toMatchObject(expected);
  });

  it('recognizes a waybill through the browser alone, and suggests the group for its three prefixes', async () => {
    await expect(harness(split).tracker.recognizeWithBrowser!(SAMPLE)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-10-12T00:45:00.000Z' });
    await expect(harness(null, 412).tracker.recognizeWithBrowser!(WAYBILL)).resolves.toMatchObject({ known: false });
    for (const prefix of ['057', '074', '129']) {
      expect(detectCarrierMatch(`${prefix}12345675`)).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['air-france-klm-cargo']) });
    }
  });

  it('reads its number from the address of its page', () => {
    for (const written of ['074-12345675', WAYBILL]) {
      expect(parseTrackingInput(airFranceKlmPageUrl(written))).toMatchObject({ carrier: 'air-france-klm-cargo', trackingNumber: written });
    }
  });

  it('maps every status it stages', () => {
    for (const entry of statuses.entries.filter(({ stage }) => stage)) {
      expect(statusMapAnswer({ carrier: 'air-france-klm-cargo', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});
