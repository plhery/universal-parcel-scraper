import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { relayedWordingStage, statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { askedOnlyWhenNamed } from '../../core/testing/recognition.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, NATIONEX_ENDPOINT, NationexTracker } from './adapter.js';
import { normalizeNationexNumber, parseNationex } from './parser.js';
import { nationexScanStage, nationexStateLabel, nationexStateStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '900000123';
const TRANSIT = '900000456';
const CREATED = '900000789';
const SHIPMENT = '900000321';
const ABSENT = '900000999';
// The public sample the fixture `public.json` answers.
const PUBLIC = '518908681';
// A parsed fixture that tests change in place.
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const NOT_FOUND = { code: 404, message: 'Sorry, no results.' };
const MISSING = (number: string) => ({ error: true, url: `https://nationex.com/api/tracking/${number}?language=en`, statusCode: 404,
  statusMessage: 'Nationex API request failed.', message: 'Nationex API request failed.' });
const NO_ROUTE = (path: string) => ({ error: true, url: `https://nationex.com${path}`, statusCode: 404,
  statusMessage: `Page not found: ${path}`, message: `Page not found: ${path}`, data: { path } });
const reply = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
const moved = (location: string, status = 302) => new Response(null, { status, headers: { Location: location } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const carrier = (fetcher: typeof fetch) => adapter(environment(fetcher));
const rows = (result: ReturnType<typeof parseNationex>) => result.events!.map((event) => [event.local_time, event.provider_code, event.stage]);
/** The transit fixture with its state, and its state history's newest entry, changed. */
const transitWith = (state: string | number, latest?: string | number): Reply => {
  const shipment = fixture('transit');
  shipment.ShipmentStatus = state;
  if (latest !== undefined) shipment.StatusHistories.push({ ...shipment.StatusHistories.at(-1), ShipmentStatus: latest });
  return shipment;
};
/** A scan added to the transit fixture's parcel, newest. */
const withScan = (shipment: Reply, scan: Reply): Reply => {
  shipment.Parcels[0].History.unshift({ ...shipment.Parcels[0].History[0], ...scan });
  return shipment;
};
/** A fixture as a lookup without the owner's key gets it: no scans. */
const unscanned = (name: string): Reply => {
  const shipment = fixture(name);
  for (const parcel of shipment.Parcels) parcel.History = [];
  return shipment;
};

describe('Nationex tracking adapter', () => {
  it('asks the shipment service once for the whole number through the supplied transport and records the step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new NationexTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' #900 000 123 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://nationex.com/api/tracking/${DELIVERED}?language=en`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init!.body).toBeUndefined();
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'nationex', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered parcel newest first, as wall clocks, with each scan once and its depot', () => {
    const result = parseNationex(fixture('delivered'), DELIVERED);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivery completed - Parcel left at the front door', last_update: null,
      last_update_local: '2026-03-04T14:05:12', expected_delivery: null,
      receiver_address: 'A1A 1A1 SYNTHETICTOWN', signed_by: 'SYNTHETIC SIGNER',
      events: [
        { local_time: '2026-03-04T14:05:12', description: 'Picture taken', location: 'EXAMPLEVILLE', provider_code: '730' },
        { local_time: '2026-03-04T14:05:12', description: 'Delivery completed - Parcel left at the front door', location: 'EXAMPLEVILLE',
          provider_code: '119', stage: 'delivered', stage_source: 'carrier_map' },
        { local_time: '2026-03-04T08:01:40', description: 'Delivery notifications sent to the consignee', location: 'EXAMPLEVILLE', provider_code: '720' },
        { local_time: '2026-03-04T07:12:03', description: 'Parcel out for delivery', location: 'EXAMPLEVILLE', provider_code: '900',
          stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { local_time: '2026-03-04T03:22:51', description: 'Parcel scanned', location: 'SAMPLE HUB', provider_code: '901',
          stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-03T22:47:09', description: 'Parcel scanned', location: 'SAMPLE HUB', provider_code: '903',
          stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-03T16:31:27', description: 'Pickup of the parcel confirmed', location: 'EXAMPLEVILLE', provider_code: '52',
          stage: 'accepted', stage_source: 'carrier_map' },
        { local_time: '2026-03-03T09:15:00', description: 'Driver in route for pickup', location: 'EXAMPLEVILLE', provider_code: '910',
          stage: 'registered', stage_source: 'carrier_map' },
        { local_time: '2026-03-02T17:16:11', description: 'Shipment created', provider_code: '538', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    // Positions, references, notes and help texts stay behind.
    const text = JSON.stringify(result);
    for (const value of ['SYNTHETIC-REF-77', 'Synthetic note', 'Synthetic help', '46.75', '-71.25', '4242', 'Livraison']) {
      expect(text, value).not.toContain(value);
    }
    // The French wording stands in when the English is missing.
    const french = fixture('delivered');
    french.Parcels[0].History[1].DescriptionEn = null;
    expect(parseNationex(french, DELIVERED).events![1]).toMatchObject({ description: 'Livraison complétée - Colis laissé à la porte avant', stage: 'delivered' });
  });

  it('keeps scans of one instant in the carrier’s order', () => {
    const shipment = fixture('transit');
    const history = shipment.Parcels[0].History.reverse();
    history[2].ProcessedDate = history[1].ProcessedDate;
    expect(parseNationex(shipment, TRANSIT).events!.map((event) => event.provider_code)).toEqual(['901', '903', '52', '910', '538']);
  });

  it('shows the expected day only while the parcel is on its way and the day has not passed', () => {
    expect(parseNationex(fixture('transit'), TRANSIT)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      current_stage_source: 'carrier_map', last_status_text: 'Parcel scanned', last_update_local: '2026-03-11T03:22:51', expected_delivery: '2026-03-12' });
    // Before the pickup the tracker says the day is still to come.
    expect(parseNationex(fixture('created'), CREATED)).toMatchObject({ status: 'pending', current_stage: 'registered',
      last_status_text: 'Shipment created', expected_delivery: null });
    const late = fixture('transit');
    late.Parcels[0].EstimatedDeliveryDate = '2026-03-10';
    expect(parseNationex(late, TRANSIT).expected_delivery).toBeNull();
    const today = fixture('transit');
    today.Parcels[0].EstimatedDeliveryDate = '2026-03-11';
    expect(parseNationex(today, TRANSIT).expected_delivery).toBe('2026-03-11');
    for (const value of ['', null, '2026-02-30', '12/03/2026', '2026-03-12T09:30:00']) {
      const odd = fixture('transit');
      odd.Parcels[0].EstimatedDeliveryDate = value;
      expect(parseNationex(odd, TRANSIT).expected_delivery, String(value)).toBeNull();
    }
  });

  it('reads the range of days, the span of clock times and the expected time as the estimate', () => {
    const transitWithEstimate = (fields: Record<string, unknown>) => {
      const shipment = fixture('transit');
      Object.assign(shipment.Parcels[0], fields);
      return parseNationex(shipment, TRANSIT);
    };
    const days = { EstimatedDeliveryDateRangeStart: '2026-03-12T00:00:00', EstimatedDeliveryDateRangeEnd: '2026-03-13T00:00:00' };
    // A range of days runs from its first day to its last, as the tracker shows it, and is read in any order.
    expect(transitWithEstimate(days)).toMatchObject({ expected_delivery_from: '2026-03-12', expected_delivery: '2026-03-13' });
    expect(transitWithEstimate({ EstimatedDeliveryDateRangeStart: '2026-03-13T00:00:00', EstimatedDeliveryDateRangeEnd: '2026-03-12T00:00:00' }))
      .toMatchObject({ expected_delivery_from: '2026-03-12', expected_delivery: '2026-03-13' });
    // A missing end is the expected day.
    expect(transitWithEstimate({ EstimatedDeliveryDateRangeEnd: '2026-03-14T00:00:00' }))
      .toMatchObject({ expected_delivery_from: '2026-03-12', expected_delivery: '2026-03-14' });
    // A span of clock times within those days narrows them, and so does the expected time on a single day.
    const slot = { EstimatedDeliveryDateTimeStart: '2026-03-12T09:00:00', EstimatedDeliveryDateTimeEnd: '2026-03-12T12:00:00' };
    const narrowed = transitWithEstimate({ ...days, ...slot, EstimatedDeliveryTime: '10:30' });
    expect(narrowed).toMatchObject({ expected_delivery: '2026-03-12 09:00–12:00' });
    expect(narrowed).not.toHaveProperty('expected_delivery_from');
    expect(narrowed).not.toHaveProperty('unread_estimates');
    expect(transitWithEstimate({ EstimatedDeliveryTime: '10:30' })).toMatchObject({ expected_delivery: '2026-03-12 10:30' });
    // A span outside the days, or backwards, leaves the days.
    expect(transitWithEstimate({ ...slot, EstimatedDeliveryDateTimeStart: '2026-03-11T09:00:00', EstimatedDeliveryDateTimeEnd: '2026-03-11T12:00:00' }))
      .toMatchObject({ expected_delivery: '2026-03-12' });
    expect(transitWithEstimate({ EstimatedDeliveryDateTimeStart: '2026-03-12T12:00:00', EstimatedDeliveryDateTimeEnd: '2026-03-12T09:00:00' }))
      .toMatchObject({ expected_delivery: '2026-03-12' });
    // An estimate whose days have passed is dropped, as the expected day is.
    expect(transitWithEstimate({ EstimatedDeliveryDate: '2026-03-10', EstimatedDeliveryTime: '10:30' }).expected_delivery).toBeNull();
    // The shipment's estimate is that of the parcel that ends last; a parcel number reads that parcel's.
    const shipment = fixture('multi-parcel');
    shipment.Parcels[1].EstimatedDeliveryTime = '13:00';
    expect(parseNationex(shipment, SHIPMENT)).toMatchObject({ expected_delivery: '2026-03-25 13:00' });
    expect(parseNationex(shipment, `${SHIPMENT}02`)).toMatchObject({ expected_delivery: '2026-03-25 13:00' });
  });

  it('names the estimate fields the parcels in view fill that the adapter cannot read', () => {
    for (const [name, number] of [['transit', TRANSIT], ['delivered', DELIVERED], ['multi-parcel', SHIPMENT], ['public', PUBLIC]]) {
      expect(parseNationex(fixture(name!), number!), name).not.toHaveProperty('unread_estimates');
    }
    // A delivered parcel still shows the field's shape.
    const delivered = fixture('delivered');
    delivered.Parcels[0].EstimatedDeliveryDateTimeExact = '2026-03-04T14:00:00';
    expect(parseNationex(delivered, DELIVERED)).toMatchObject({ expected_delivery: null, unread_estimates: ['EstimatedDeliveryDateTimeExact'] });
    // Clock times with an offset, a time of another shape, and a time over a range of days are not read.
    const odd = fixture('transit');
    Object.assign(odd.Parcels[0], { EstimatedDeliveryDateRangeEnd: '2026-03-13T00:00:00', EstimatedDeliveryTime: '10:30',
      EstimatedDeliveryDateTimeStart: '2026-03-12T09:00:00-04:00', EstimatedDeliveryDateTimeEnd: '2026-03-12T12:00:00-04:00' });
    expect(parseNationex(odd, TRANSIT)).toMatchObject({ expected_delivery_from: '2026-03-12', expected_delivery: '2026-03-13',
      unread_estimates: ['EstimatedDeliveryDateTimeStart', 'EstimatedDeliveryDateTimeEnd', 'EstimatedDeliveryTime'] });
    const span = fixture('transit');
    span.Parcels[0].EstimatedDeliveryTime = '10:30 - 12:30';
    expect(parseNationex(span, TRANSIT)).toMatchObject({ expected_delivery: '2026-03-12', unread_estimates: ['EstimatedDeliveryTime'] });
    // The shipment names what any of its parcels fills; a parcel number only that parcel's.
    const shipment = fixture('multi-parcel');
    shipment.Parcels[1].EstimatedDeliveryTime = '13:00 - 15:00';
    expect(parseNationex(shipment, SHIPMENT).unread_estimates).toEqual(['EstimatedDeliveryTime']);
    expect(parseNationex(shipment, `${SHIPMENT}02`).unread_estimates).toEqual(['EstimatedDeliveryTime']);
    expect(parseNationex(shipment, `${SHIPMENT}01`)).not.toHaveProperty('unread_estimates');
  });

  it('merges the parcels of a shipment and keeps a partial delivery on its way, while a parcel number reads that parcel', () => {
    const shipment = parseNationex(fixture('multi-parcel'), SHIPMENT);
    expect(shipment).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Partially delivered', last_update_local: '2026-03-24T11:40:00', expected_delivery: '2026-03-25' });
    // The scans both parcels share appear once.
    expect(rows(shipment)).toEqual([
      ['2026-03-24T11:40:00', '119', 'delivered'],
      ['2026-03-24T07:12:03', '900', 'out_for_delivery'],
      ['2026-03-23T22:47:09', '903', 'in_transit'],
      ['2026-03-23T16:31:27', '252', 'accepted'],
      ['2026-03-23T09:00:02', '538', 'registered'],
    ]);
    expect(parseNationex(fixture('multi-parcel'), `${SHIPMENT}01`)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_status_text: 'Delivery completed - Parcel left at the front door', expected_delivery: null });
    const second = parseNationex(fixture('multi-parcel'), `${SHIPMENT}02`);
    expect(second).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Parcel out for delivery',
      last_update_local: '2026-03-24T07:12:03', expected_delivery: '2026-03-25' });
    expect(second.events).toHaveLength(4);
  });

  it('counts a reply only when its shipment or one of its parcels is the number asked', () => {
    // The service also matches delivery notices and sender references, which name another shipment.
    for (const [name, number] of [['transit', DELIVERED], ['multi-parcel', `${SHIPMENT}03`], ['multi-parcel', `${DELIVERED}01`], ['delivered', '000000000']]) {
      expect(() => parseNationex(fixture(name!), number!), number).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const twice = fixture('multi-parcel');
    twice.Parcels[1].ParcelId = Number(`${SHIPMENT}01`);
    expect(() => parseNationex(twice, `${SHIPMENT}01`)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Numbers or strings alike.
    const strings = fixture('transit');
    strings.ShipmentId = TRANSIT;
    strings.Parcels[0].History[0].ExceptionId = '901';
    expect(parseNationex(strings, TRANSIT).events![0]).toMatchObject({ provider_code: '901', stage: 'in_transit' });
  });

  it('takes a problem the tracker shows from the state history, unless the shipment is delivered', () => {
    expect(parseNationex(transitWith('Transit', 'Attention'), TRANSIT)).toMatchObject({ status: 'exception', current_stage: 'exception',
      current_stage_source: 'carrier_map', last_status_text: 'Attention', expected_delivery: null });
    expect(parseNationex(transitWith('Transit', 500), TRANSIT)).toMatchObject({ current_stage: 'exception', last_status_text: 'Cancelled' });
    expect(parseNationex(transitWith('Delivered', 'PickupAttemptFailed'), TRANSIT)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
    expect(parseNationex(transitWith('OnHold'), TRANSIT)).toMatchObject({ current_stage: 'exception', last_status_text: 'On hold' });
    expect(parseNationex(transitWith('ReturnToSender'), TRANSIT)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseNationex(transitWith('ReturnCompleted'), TRANSIT)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    // A state the map does not know leaves the scans to decide.
    expect(parseNationex(transitWith('Mystery'), TRANSIT)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Parcel scanned' });
    // A parcel number reads the parcel's own state history.
    const parcel = fixture('multi-parcel');
    parcel.Parcels[1].ParcelStatusHistories.push({ ParcelStatus: 'RefusedDelivery' });
    expect(parseNationex(parcel, `${SHIPMENT}02`)).toMatchObject({ current_stage: 'exception', last_status_text: 'Refused delivery' });
    expect(parseNationex(parcel, SHIPMENT)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('lets a problem scan stand until the shipment is settled, and stages new wording through the shared rules', () => {
    const attempt = { ExceptionId: 150, ProcessedDate: '2026-03-11T12:00:00', DescriptionEn: 'Delivery attempt - nobody at the door' };
    expect(parseNationex(withScan(fixture('transit'), attempt), TRANSIT)).toMatchObject({ current_stage: 'failed_attempt',
      current_stage_source: expect.stringMatching(/^wording:/), last_status_text: 'Delivery attempt - nobody at the door', expected_delivery: null });
    expect(parseNationex(withScan(transitWith('Delivered'), attempt), TRANSIT)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
    const unknown = parseNationex(withScan(transitWith('Mystery'), { ...attempt, DescriptionEn: 'Synthetic note on file' }), TRANSIT);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Synthetic note on file' });
    expect(unknown.current_stage).toBeUndefined();
    expect(unknown.events![0]).toEqual({ local_time: '2026-03-11T12:00:00', description: 'Synthetic note on file', location: 'SAMPLE HUB', provider_code: '150' });
    // A state ahead of the newest scan names itself.
    expect(parseNationex(transitWith('OutForDelivery'), TRANSIT)).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
  });

  it('reads the state rows the tracker shows when the reply has no scans, as for the public sample', () => {
    const result = parseNationex(fixture('public'), PUBLIC);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-10-13T10:28:25', expected_delivery: null,
      receiver_address: 'BELLEVILLE' });
    expect(result).not.toHaveProperty('summary_only');
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events).toEqual([
      { local_time: '2026-10-13T10:28:25', description: 'Delivered', provider_code: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-10-13T07:45:38', description: 'Out for delivery', provider_code: 'OutForDelivery', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2026-10-09T02:24:04', description: 'In transit', provider_code: 'Transit', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-10-08T13:20:29', description: 'Picked up', provider_code: 'Pickup', stage: 'accepted', stage_source: 'carrier_map' },
      { local_time: '2026-10-08T09:08:52', description: 'Pickup scheduled', provider_code: 'OutForPickup', stage: 'registered', stage_source: 'carrier_map' },
      { local_time: '2026-10-07T17:16:11', description: 'Created', provider_code: 'Creation', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    // Its only parcel's number reads the same rows.
    expect(parseNationex(fixture('public'), `${PUBLIC}01`).events).toEqual(result.events);
    // The shipment's rows stand in when the parcel lists none, the French wording when the English is missing,
    // a place when the row gives one as text; a row without wording is left out.
    const shipment = fixture('public');
    shipment.Parcels[0].ParcelStatusHistories = [];
    shipment.StatusHistories[3] = { ...shipment.StatusHistories[3], ShipmentStatusEn: null, LastLocation: 'SAMPLE HUB' };
    shipment.StatusHistories[4].LastLocation = { City: 'SAMPLE HUB' };
    shipment.StatusHistories.splice(1, 0, { StatusDate: '2026-10-07T18:00:00', ShipmentStatus: 'Mystery', ShipmentStatusEn: '', ShipmentStatusFr: null });
    const rows = parseNationex(shipment, PUBLIC).events!;
    expect(rows).toHaveLength(6);
    expect(rows[1]).toEqual({ local_time: '2026-10-13T07:45:38', description: 'Out for delivery', provider_code: 'OutForDelivery',
      stage: 'out_for_delivery', stage_source: 'carrier_map' });
    expect(rows[2]).toEqual({ local_time: '2026-10-09T02:24:04', description: 'En transit', location: 'SAMPLE HUB', provider_code: 'Transit',
      stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it('reads a shipment of several parcels by the shipment’s rows, and a parcel number by that parcel’s', () => {
    const shipment = parseNationex(unscanned('multi-parcel'), SHIPMENT);
    expect(shipment).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Partially delivered' });
    expect(rows(shipment)).toEqual([
      ['2026-03-24T11:40:00', 'PartiallyDelivered', 'in_transit'],
      ['2026-03-24T07:12:03', 'OutForDelivery', 'out_for_delivery'],
      ['2026-03-23T22:47:09', 'Transit', 'in_transit'],
      ['2026-03-23T16:31:27', 'Pickup', 'accepted'],
      ['2026-03-23T09:00:02', 'Creation', 'registered'],
    ]);
    const parcel = parseNationex(unscanned('multi-parcel'), `${SHIPMENT}01`);
    expect(parcel).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update_local: '2026-03-24T11:40:00' });
    expect(rows(parcel)).toEqual([['2026-03-24T11:40:00', 'Delivered', 'delivered'], ['2026-03-24T07:12:03', 'OutForDelivery', 'out_for_delivery']]);
    // A state the map does not know takes the shared wording rules, or no stage.
    const odd = unscanned('multi-parcel');
    odd.Parcels[0].ParcelStatusHistories.push({ StatusDate: '2026-03-24T12:00:00', ParcelStatus: 'Mystery', ShipmentStatusEn: 'Synthetic note on file' });
    expect(parseNationex(odd, `${SHIPMENT}01`).events![0]).toEqual({ local_time: '2026-03-24T12:00:00', description: 'Synthetic note on file',
      provider_code: 'Mystery' });
  });

  it('lists the pickup-point events the tracker shows and waits at the pickup point until the parcel is collected', () => {
    const dropped = fixture('public');
    dropped.PickupPointEvents = [{ code: 390, date: '2026-10-13T10:28:25' }, { code: '390', date: '2026-10-13T10:28:25' },
      { code: 777, date: '2026-10-13T11:00:00' }];
    const waiting = parseNationex(dropped, PUBLIC);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: 'Deposited at pickup point', last_update_local: '2026-10-13T10:28:25' });
    // The delivery state at the drop's clock is the drop itself; other codes are not listed.
    expect(rows(waiting).slice(0, 2)).toEqual([['2026-10-13T10:28:25', '390', 'ready_for_pickup'], ['2026-10-13T07:45:38', 'OutForDelivery', 'out_for_delivery']]);
    expect(waiting.events).toHaveLength(6);
    dropped.PickupPointEvents = [{ code: 390, date: '2026-10-13T10:28:25' }, { code: 319, date: '2026-10-14T16:02:11' }];
    const collected = parseNationex(dropped, PUBLIC);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Collected from pickup point' });
    expect(rows(collected).slice(0, 2)).toEqual([['2026-10-14T16:02:11', '319', 'delivered'], ['2026-10-13T10:28:25', '390', 'ready_for_pickup']]);
    dropped.ShipmentStatus = 'ReturnToSender';
    dropped.PickupPointEvents = [{ code: 390, date: '2026-10-13T10:28:25' }, { code: 353, date: '2026-10-20T09:00:00' }];
    const returned = parseNationex(dropped, PUBLIC);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return to sender' });
    expect(returned.events![0]).toEqual({ local_time: '2026-10-20T09:00:00', description: 'Return to sender', provider_code: '353',
      stage: 'exception', stage_source: 'carrier_map' });
  });

  it('answers with the state alone when nothing lists a scan or a state row, and has no history without either', () => {
    const empty = fixture('created');
    empty.Parcels[0].History = [];
    empty.Parcels[0].ParcelStatusHistories = [];
    empty.StatusHistories = [];
    expect(parseNationex(empty, CREATED)).toEqual({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Created', last_update: null, expected_delivery: null, receiver_address: 'A1A 1A1 SYNTHETICTOWN',
      summary_only: true, events: [] });
    empty.ShipmentStatus = 'Mystery';
    expect(() => parseNationex(empty, CREATED)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('caps the history it returns', () => {
    const long = fixture('transit');
    long.Parcels[0].History = Array.from({ length: 120 }, (_, index) => ({ ...long.Parcels[0].History[0],
      ProcessedDate: `2026-03-${String(1 + Math.floor(index / 24)).padStart(2, '0')}T${String(index % 24).padStart(2, '0')}:00:00` }));
    const result = parseNationex(long, TRANSIT);
    expect(result.events).toHaveLength(100);
    expect(result.history_truncated).toBe(true);
    expect(result.events![0]!.local_time).toBe('2026-03-05T23:00:00');
  });

  it('keeps only the exact not-found notice as a missing shipment', () => {
    expect(() => parseNationex(NOT_FOUND, ABSENT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const payload of [{ code: 404, message: 'Something else' }, { code: 500, message: 'Sorry, no results.' },
      { name: 'Bad Request', message: 'Unable to verify your data submission.', code: 0, status: 400 },
      { message: 'cURL error 28: Operation timed out' }, { status: 502 }]) {
      expect(() => parseNationex(payload, ABSENT), JSON.stringify(payload)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('rejects replies it cannot read', () => {
    const broken: Array<(shipment: Reply) => void> = [
      (shipment) => { shipment.ShipmentId = 12345; },
      (shipment) => { shipment.ShipmentId = null; },
      (shipment) => { shipment.Parcels = null; },
      (shipment) => { shipment.Parcels = [null]; },
      (shipment) => { shipment.Parcels[0].History = {}; },
      (shipment) => { shipment.Parcels[0].History[0] = 'scan'; },
      (shipment) => { shipment.Parcels[0].History[0].ProcessedDate = '2026-02-30T10:00:00'; },
      (shipment) => { shipment.Parcels[0].History[0].ProcessedDate = '2026-03-11T24:00:00'; },
      (shipment) => { shipment.Parcels[0].History[0].ProcessedDate = '2026-03-11T10:00:00+01:00'; },
      (shipment) => { shipment.Parcels[0].History[0].ProcessedDate = null; },
      (shipment) => { Object.assign(shipment.Parcels[0].History[0], { DescriptionEn: '', DescriptionFr: null }); },
      (shipment) => { shipment.Parcels[0].History[0].CityDepot = { name: 'SAMPLE HUB' }; },
      (shipment) => { shipment.StatusHistories = 'Transit'; },
      (shipment) => { shipment.StatusHistories.push(null); },
      (shipment) => { shipment.ShipmentStatus = ['Transit']; },
      (shipment) => { shipment.Parcels = Array.from({ length: 301 }, () => shipment.Parcels[0]); },
      // State rows and pickup-point events, read when the parcels list no scan.
      (shipment) => { shipment.Parcels[0].History = []; shipment.Parcels[0].ParcelStatusHistories[0].StatusDate = '2026-03-10T16:31:27Z'; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.Parcels[0].ParcelStatusHistories[0].StatusDate = null; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.Parcels[0].ParcelStatusHistories[0].ShipmentStatusEn = ['Picked up']; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.Parcels[0].ParcelStatusHistories = []; shipment.StatusHistories[0] = 'Creation'; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.PickupPointEvents = {}; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.PickupPointEvents = [null]; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.PickupPointEvents = [{ code: 390, date: '13/10/2026 10:28' }]; },
      (shipment) => { shipment.Parcels[0].History = []; shipment.PickupPointEvents = [{ code: 319, date: null }]; },
    ];
    for (const [index, change] of broken.entries()) {
      const shipment = fixture('transit');
      change(shipment);
      expect(() => parseNationex(shipment, TRANSIT), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const payload of [null, [], 'Sorry, no results.', { Shipments: [] }]) {
      expect(() => parseNationex(payload, TRANSIT), JSON.stringify(payload)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes nine-digit shipment and eleven-digit parcel numbers only, without a request', async () => {
    expect(normalizeNationexNumber(' 900 000 123 ')).toBe(DELIVERED);
    expect(normalizeNationexNumber('#90000032101')).toBe(`${SHIPMENT}01`);
    const fetcher = vi.fn<typeof fetch>();
    // A delivery notice, a sender reference, and numbers of other lengths.
    for (const number of ['123456', 'REF-77', '90000012', '9000001234', '900000123012', '90000O123', '', `${'9'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads the site’s not-found answer as unknown and recognizes a known shipment, from plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('transit'))).mockResolvedValueOnce(reply(MISSING(ABSENT), 404))
      .mockResolvedValueOnce(reply(MISSING(ABSENT), 404));
    // A local clock dates the last activity without an instant.
    await expect(carrier(fetcher).recognize!(TRANSIT)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-11T03:22:51' });
    await expect(carrier(fetcher).recognize!(ABSENT)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    // The old service's notice, with HTTP 200, still reads as unknown.
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(NOT_FOUND))).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'not_found' });
    // Another shipment's reference match is no answer either way.
    const other = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('transit')));
    await expect(carrier(other).recognize!(ABSENT)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [404, 'transport'], [410, 'transport'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('', status));
      await expect(carrier(fetcher).track({ number: ABSENT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(ABSENT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('keeps a missing route, another 404 and HTTP 410 apart from a missing shipment', async () => {
    for (const [body, status] of [[NO_ROUTE(`/api/tracking/${ABSENT}`), 404], [{ ...MISSING(ABSENT), statusCode: 500 }, 404],
      [{ ...MISSING(ABSENT), message: 'Synthetic failure' }, 404], [{ ...MISSING(ABSENT), error: false }, 404], ['Not Found', 404],
      ['<html><body>Not Found</body></html>', 404], [MISSING(ABSENT), 410]] as const) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(body, status));
      await expect(carrier(fetcher).track({ number: ABSENT }), JSON.stringify(body)).rejects.toMatchObject({ kind: 'transport' });
      await expect(carrier(fetcher).recognize!(ABSENT)).rejects.toMatchObject({ kind: 'transport' });
    }
    // The site's not-found message with HTTP 200 is no shipment and no answer.
    const odd = vi.fn<typeof fetch>().mockImplementation(async () => reply(MISSING(ABSENT)));
    await expect(carrier(odd).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('keeps redirects, challenges, pages and oversized replies apart from missing shipments', async () => {
    for (const response of [() => moved('https://nationex.com/reperage'), () => moved('/', 301), () => new Response(null, { status: 307 })]) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response());
      await expect(carrier(fetcher).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'indeterminate' });
      await expect(carrier(fetcher).recognize!(ABSENT)).rejects.toMatchObject({ kind: 'indeterminate' });
    }
    const challenge = vi.fn<typeof fetch>().mockImplementation(async () =>
      reply('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>'));
    await expect(carrier(challenge).track({ number: ABSENT })).rejects.toMatchObject({ kind: 'challenge' });
    for (const body of ['', '<html><head><title>Maintenance</title></head><body>Back soon</body></html>', '{"ShipmentId":']) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(body));
      await expect(carrier(fetcher).track({ number: ABSENT }), body).rejects.toMatchObject({ kind: 'schema' });
    }
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(4_100_000)));
    await expect(carrier(large).track({ number: TRANSIT })).rejects.toThrow('unexpectedly large');
  });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture('transit')));
    await expect(carrier(flaky).track({ number: TRANSIT })).resolves.toMatchObject({ status: 'in_transit' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('transit')));
    await expect(carrier(immediate).track({ number: TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) }))
      .rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: TRANSIT }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: TRANSIT }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('suggests nine- and eleven-digit numbers, asks recognition only for lookups from Canada, and routes a named number', async () => {
    // Synthetic shipment and parcel numbers; a nine-digit number that passes TNT's check digit asks TNT first.
    expect(recognitionAskedCarriers('599999990', { countryHint: 'CA' })).toEqual(['tnt', 'nationex']);
    for (const number of ['599999991', '59999999001']) {
      const match = detectCarrierMatch(number);
      expect(match.carrier, number).not.toBe('nationex');
      expect(match.candidates, number).toContain('nationex');
      expect(recognitionAskedCarriers(number, { countryHint: 'CA' })[0], number).toBe('nationex');
      for (const countryHint of [undefined, 'US', 'IE', 'FR', 'BR']) {
        expect(askedOnlyWhenNamed(number, 'nationex', { countryHint }), `${number} ${countryHint}`).toBe(true);
      }
    }
    for (const number of ['59999999', '5999999900', '599999990012']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('nationex');
    }
    for (const link of [`https://nationex.com/reperage/${DELIVERED}`, `https://www.nationex.com/tracking/${DELIVERED}/`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: 'nationex', source: 'link' });
    }
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'nationex' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'nationex', source: 'nationex', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url) === `${NATIONEX_ENDPOINT}${DELIVERED}?language=en`)).toBe(true);
  });
});

describe('Nationex status vocabulary', () => {
  it('records every scan code and state the maps know with the stage they give', () => {
    for (const entry of statuses.entries) {
      const stage = 'stage' in entry ? entry.stage : undefined;
      if (entry.note?.startsWith('A shipment state')) {
        expect(nationexStateStage(entry.code), entry.code).toBe(stage);
        expect(nationexScanStage(entry.code), entry.code).toBeUndefined();
        expect(statusMapAnswer({ carrier: 'nationex', providerCode: entry.code, description: entry.wording ?? entry.code }), entry.code)
          .toEqual({ kind: 'mapped', stage });
        if ('wording' in entry) expect(nationexStateLabel(entry.code), entry.code).toBe(entry.wording);
        continue;
      }
      expect(nationexScanStage(entry.code), entry.code).toBe(stage);
      expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording!)), entry.code).toBe(stage);
      expect(statusMapAnswer({ carrier: 'nationex', providerCode: entry.code, description: entry.wording! }), entry.code)
        .toEqual(stage ? { kind: 'mapped', stage } : { kind: 'intentional_gap', note: expect.any(String) });
    }
    expect(nationexStateStage('500')).toBe('exception');
    // Numeric states are left to the parser: scan codes take numbers.
    expect(statusMap.stage('500', 'cancelled')).toBeUndefined();
    expect(nationexStateLabel('501')).toBe('Cancelled');
    expect(nationexStateLabel('PartiallyOutForDelivery')).toBe('Partially out for delivery');
    for (const code of ['constructor', 'toString', '0', '1190']) {
      expect(nationexScanStage(code), code).toBeUndefined();
      expect(nationexStateStage(code), code).toBeUndefined();
    }
    expect(statusMapAnswer({ carrier: 'nationex', providerCode: '150', description: 'Parcel scanned' })).toEqual({ kind: 'unknown' });
  });

  it('reads a scan a universal provider relays without its code by its whole wording', () => {
    for (const entry of statuses.entries) {
      if (entry.note?.startsWith('A shipment state')) continue;
      const stage = 'stage' in entry ? entry.stage : undefined;
      expect(statusMapAnswer({ carrier: 'nationex', providerCode: null, description: entry.wording! }), entry.code)
        .toEqual(stage ? { kind: 'mapped', stage } : { kind: 'intentional_gap', note: expect.any(String) });
      expect(relayedWordingStage('nationex', entry.wording!), entry.code).toBe(stage);
    }
    expect(relayedWordingStage('nationex', 'Parcel scanned twice')).toBeUndefined();
  });
});
