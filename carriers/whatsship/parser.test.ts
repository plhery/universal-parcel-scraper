import { describe, expect, it } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { normalizeWhatsShipNumber, parseWhatsShip } from './parser.js';
import { statusMap, whatsShipStage, whatsShipStatus } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Entirely synthetic: public samples and live replies stay outside the test fixtures.
const NUMBER = `WS${'1'.repeat(17)}DL`;
const OTHER = `WS${'2'.repeat(17)}DL`;
const scan = (fields: Record<string, unknown> = {}) => ({
  ProcessDate: '2026-01-10T09:00:00', ProcessTimezone: 'UTC+08:00', TrackNodeCode: 'ORDER_CREATION',
  ProcessContent: 'Shipment information received', ProcessCity: '', ProcessProvince: '', ProcessCountry: '', ...fields,
});
const reply = (rows: Record<string, unknown>[] = [scan()]) => ({
  TimeStamp: '2030-01-01T00:00:00Z',
  Item: { OrderNumber: NUMBER, CountryCode: 'US', TrackingNumber: `GF${'3'.repeat(13)}`, WayBillNumber: `YT${'4'.repeat(16)}`,
    PackageNumber: `MGP${'5'.repeat(13)}`, PackageState: '3', TrackingStatus: 50, OrderTrackingDetails: rows },
});

describe('WhatsShip public order-reference parser', () => {
  it('shares a bounded whole-reference validator with the adapter', () => {
    expect(normalizeWhatsShipNumber(`  ${NUMBER.toLowerCase()}  `)).toBe(NUMBER);
    for (const input of ['', NUMBER.slice(1), NUMBER.slice(0, -1), `${NUMBER}${OTHER}`, 'x'.repeat(65), `GF${'1'.repeat(13)}`]) {
      expect(() => normalizeWhatsShipNumber(input)).toThrow(InvalidInputError);
    }
  });

  it('requires the whole order reference, even when a partner field echoes the request', () => {
    for (const order of [OTHER, '', NUMBER.slice(0, -1), `${NUMBER};${OTHER}`, `${NUMBER}${' '.repeat(70)}`]) {
      const data = reply(); data.Item.OrderNumber = order; data.Item.TrackingNumber = NUMBER;
      expect(() => parseWhatsShip(data, NUMBER)).toThrow(SchemaError);
    }
    expect(() => parseWhatsShip({ Item: { TrackingNumber: NUMBER, OrderTrackingDetails: [scan()] } }, NUMBER)).toThrow(SchemaError);
    const normalized = reply(); normalized.Item.OrderNumber = ` ${NUMBER.toLowerCase()} `;
    expect(parseWhatsShip(normalized, NUMBER).events).toHaveLength(1);
  });

  it("keeps a record the line has renamed with its own numbers, unless it names another WS reference", () => {
    const renamed = reply(); renamed.Item.OrderNumber = '9'.repeat(18); renamed.Item.TrackingNumber = '9'.repeat(18);
    expect(parseWhatsShip(renamed, NUMBER).events).toHaveLength(1);
    const other = reply(); other.Item.OrderNumber = '9'.repeat(18);
    Object.assign(other.Item, { CustomerOrderNumber: OTHER });
    expect(() => parseWhatsShip(other, NUMBER)).toThrow(SchemaError);
  });

  it('recognizes only the exact observed absence envelope', () => {
    expect(() => parseWhatsShip({ error: 'Tracking number not exist!', status: 422 }, NUMBER)).toThrow(NotFoundError);
    for (const data of [
      { error: 'Tracking number not exist!', status: '422' },
      { error: 'Tracking number not exist!', status: 500 },
      { error: 'Tracking number not exist!', status: 422, Item: reply().Item },
      { error: 'Please try again', status: 422 },
      { error: 'Too many requests', status: 429 },
      { error: 'Authentication failed', status: 401 },
      { error: 'Tracking number not exist!' },
    ]) expect(() => parseWhatsShip(data, NUMBER)).toThrow(IndeterminateError);
  });

  it('keeps malformed envelopes and an empty known history separate from absence', () => {
    for (const data of [null, [], {}, { Item: null }, { Item: [] }, { Item: { OrderNumber: NUMBER } },
      { Item: { OrderNumber: NUMBER, OrderTrackingDetails: {} } }, { Item: { OrderNumber: NUMBER, OrderTrackingDetails: [null] } }]) {
      expect(() => parseWhatsShip(data, NUMBER)).toThrow(SchemaError);
    }
    expect(() => parseWhatsShip(reply([]), NUMBER)).toThrowError(expect.objectContaining({
      name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed',
    }));
    expect(() => parseWhatsShip(reply([]), NUMBER)).toThrow(NoHistoryError);
  });

  it('projects dated scans newest first with each scan offset preserved', () => {
    const data = reply([
      scan(),
      scan({ ProcessDate: '2026-01-11T08:15:00', TrackNodeCode: 'FIRST_MILE_ARRIVE', ProcessContent: 'Arrived at origin facility',
        ProcessCity: 'Synthetic Origin', ProcessProvince: 'Synthetic Province' }),
      scan({ ProcessDate: '2026-01-12T09:45:00', ProcessTimezone: 'UTC-07:00', TrackNodeCode: 'DELIVERED',
        ProcessContent: 'Delivered, Door/Yard.', ProcessCity: 'Synthetic Destination', ProcessCountry: 'US' }),
    ]);
    const result = parseWhatsShip(data, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      provider_code: 'DELIVERED', last_status_text: 'Delivered, Door/Yard.', last_update: '2026-01-12T09:45:00-07:00', last_update_local: null,
      delivered_at: '2026-01-12T09:45:00-07:00', destination_country: 'US', expected_delivery: null });
    expect(result.events).toEqual([
      { time: '2026-01-12T09:45:00-07:00', description: 'Delivered, Door/Yard.', provider_code: 'DELIVERED',
        location: 'Synthetic Destination, US', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2026-01-11T08:15:00+08:00', description: 'Arrived at origin facility', provider_code: 'FIRST_MILE_ARRIVE',
        location: 'Synthetic Origin, Synthetic Province', stage: 'accepted', stage_source: 'carrier_map' },
      { time: '2026-01-10T09:00:00+08:00', description: 'Shipment information received', provider_code: 'ORDER_CREATION',
        stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result.history_truncated).toBeUndefined();
  });

  it('orders cross-border instants rather than their wall-clock digits', () => {
    const result = parseWhatsShip(reply([
      scan({ ProcessDate: '2026-01-10T12:00:00', ProcessTimezone: 'UTC+08:00', ProcessContent: 'Earlier instant' }),
      scan({ ProcessDate: '2026-01-10T10:00:00', ProcessTimezone: 'UTC-07:00', ProcessContent: 'Later instant' }),
    ]), NUMBER);
    expect(result.events!.map(event => event.description)).toEqual(['Later instant', 'Earlier instant']);
  });

  it('sorts shuffled dated rows and removes only duplicate projected events', () => {
    const first = scan({ ProcessDate: '2026-01-10T08:00:00', ProcessContent: 'First milestone' });
    const later = scan({ ProcessDate: '2026-01-12T08:00:00', ProcessContent: 'Newest milestone' });
    const middle = scan({ ProcessDate: '2026-01-11T08:00:00', ProcessContent: 'Middle milestone' });
    const result = parseWhatsShip(reply([middle, later, first, { ...middle, IrrelevantField: 'ignored' }]), NUMBER);
    expect(result.events!.map(event => event.description)).toEqual(['Newest milestone', 'Middle milestone', 'First milestone']);
  });

  it('preserves distinct same-clock scans and the source chronology of their ties', () => {
    const result = parseWhatsShip(reply([
      scan(),
      scan({ ProcessDate: '2026-01-11T09:00:00', ProcessContent: 'First tied milestone' }),
      scan({ ProcessDate: '2026-01-11T09:00:00', ProcessContent: 'Second tied milestone' }),
    ]), NUMBER);
    expect(result.events!.map(event => event.description)).toEqual(['Second tied milestone', 'First tied milestone', 'Shipment information received']);
    const newest = [scan({ ProcessDate: '2026-01-11T09:00:00', ProcessContent: 'Newest tie' }),
      scan({ ProcessDate: '2026-01-11T09:00:00', ProcessContent: 'Older tie' }), scan()];
    expect(parseWhatsShip(reply(newest), NUMBER).events!.map(event => event.description)).toEqual(['Newest tie', 'Older tie', 'Shipment information received']);
  });

  it('leaves clocks without an offset local, with no invented UTC delivery instant', () => {
    const result = parseWhatsShip(reply([
      scan({ ProcessTimezone: null }),
      scan({ ProcessDate: '2026-01-12T09:45:00', ProcessTimezone: '', TrackNodeCode: 'DELIVERED', ProcessContent: 'Delivered, Door/Yard.' }),
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-12T09:45:00' });
    expect(result.events![0]).toHaveProperty('local_time', '2026-01-12T09:45:00');
    expect(result.events![0]).not.toHaveProperty('time');
    expect(result.delivered_at).toBeUndefined();
  });

  it('dates the rows of a feed without offsets on its home clock in China until the parcel lands, then on the destination\'s', () => {
    const raw = (ProcessDate: string, ProcessContent: string) => ({ ProcessDate, ProcessContent, TrackingStatus: 20, ProcessLocation: null });
    const data = reply([
      raw('2026-01-15 14:12:00', 'Customs clearance completed'), raw('2026-01-14 11:35:38', 'Start import Customs clearance'),
      raw('2026-01-14 11:46:00', 'Arrived at airport'), raw('2026-01-14 04:24:00', 'Leaving the originating airport'),
      raw('2026-01-12 20:19:14', 'scanned in Warehouse'),
    ]);
    data.Item.CountryCode = 'MX';
    expect(dateLocalClocks('whatsship', parseWhatsShip(data, NUMBER)).events!.map(event => [event.time, event.time_zone_basis])).toEqual([
      ['2026-01-15T14:12:00-06:00', 'destination'], ['2026-01-14T11:46:00-06:00', 'destination'], ['2026-01-14T11:35:38-06:00', 'destination'],
      ['2026-01-14T04:24:00+08:00', 'carrier'], ['2026-01-12T20:19:14+08:00', 'carrier'],
    ]);
  });

  it('dates the clearance and the take-off in Asia before a landing in the United States whose digits are earlier', () => {
    const local = (ProcessDate: string, TrackNodeCode: string, ProcessContent: string, ProcessCity = '', ProcessCountry = '') =>
      scan({ ProcessTimezone: null, ProcessDate, TrackNodeCode, ProcessContent, ProcessCity, ProcessCountry });
    const result = dateLocalClocks('whatsship', parseWhatsShip(reply([
      local('2026-01-12T16:16:27', 'ARRIVE_CONFIRM_OC', 'Arrived at the origin international airport', 'INCHEON', 'KR'),
      local('2026-01-15T13:35:00', 'CUSTOMS_PROCESSING', 'Start Customs Clearence', 'CHICAGO, ILLINOIS', 'US'),
      local('2026-01-15T14:33:00', 'CUSTOMS_COMPLETE', 'Clearance processing completed - Import'),
      local('2026-01-15T23:57:09', 'EXPORT CUSTOMS COMPLETE', 'Clearence processing completed - Export'),
      local('2026-01-16T00:33:00', 'MAIN_LINE_ARRIVE', 'International flight has arrived', 'CHICAGO, ILLINOIS', 'US'),
      local('2026-01-16T01:00:00', 'MAIN_LINE_DEPART', 'International flight has departed'),
    ]), NUMBER));
    expect(result.events!.map(event => [event.provider_code, event.time])).toEqual([
      ['MAIN_LINE_ARRIVE', '2026-01-16T00:33:00-06:00'], ['CUSTOMS_COMPLETE', '2026-01-15T14:33:00-06:00'],
      ['CUSTOMS_PROCESSING', '2026-01-15T13:35:00-06:00'], ['MAIN_LINE_DEPART', '2026-01-16T01:00:00+09:00'],
      ['EXPORT CUSTOMS COMPLETE', '2026-01-15T23:57:09+09:00'], ['ARRIVE_CONFIRM_OC', '2026-01-12T16:16:27+09:00'],
    ]);
    expect(result).toMatchObject({ provider_code: 'MAIN_LINE_ARRIVE', last_update: '2026-01-16T00:33:00-06:00' });
    // A later flight on, days after the landing, stays where its clock puts it.
    const onward = parseWhatsShip(reply([
      local('2026-01-15T13:35:00', 'MAIN_LINE_ARRIVE', 'International flight has arrived'),
      local('2026-01-18T01:00:00', 'MAIN_LINE_DEPART', 'International flight has departed'),
    ]), NUMBER);
    expect(onward.provider_code).toBe('MAIN_LINE_DEPART');
    // Customs in Europe that began before the take-off, and a second flight the same day after a stop in Hong Kong, too.
    const codes = (...rows: ReturnType<typeof local>[]) => parseWhatsShip(reply(rows), NUMBER).events!.map(event => event.provider_code);
    expect(codes(
      local('2026-01-15T10:00:00', 'CUSTOMS_PROCESSING', 'Start Customs Clearence', 'FRANKFURT', 'DE'),
      local('2026-01-15T23:30:00', 'MAIN_LINE_DEPART', 'International flight has departed'),
    )).toEqual(['MAIN_LINE_DEPART', 'CUSTOMS_PROCESSING']);
    expect(codes(
      local('2026-01-15T03:00:00', 'MAIN_LINE_DEPART', 'International flight has departed'),
      local('2026-01-15T06:00:00', 'MAIN_LINE_ARRIVE', 'International flight has arrived', 'HONG KONG', 'HK'),
      local('2026-01-15T22:00:00', 'MAIN_LINE_DEPART', 'International flight has departed'),
    )).toEqual(['MAIN_LINE_DEPART', 'MAIN_LINE_ARRIVE', 'MAIN_LINE_DEPART']);
  });

  it("dates GOFO Canada's scans in British Columbia on the Pacific calendar WhatsShip writes them with", () => {
    const row = (ProcessDate: string, ProcessContent: string, ProcessCity = 'Burnaby', ProcessProvince = 'British Columbia') =>
      scan({ ProcessDate, ProcessTimezone: null, TrackNodeCode: null, ProcessContent, ProcessCity, ProcessProvince });
    const data = reply([
      row('2026-12-10T16:00:00', 'Arrived at local carrier', 'VANCOUVER', 'BRITISH COLUMBIA'),
      row('2026-12-10T18:10:20', 'Arrived at GOFO Regional Hub'),
      row('2026-12-11T09:05:10', 'Out for Delivery', '', ''),
    ]);
    data.Item.CountryCode = 'CA';
    const read = parseWhatsShip(data, NUMBER);
    expect(read.events!.map(({ time, local_time, time_zone, time_zone_basis }) => [time, local_time, time_zone, time_zone_basis])).toEqual([
      ['2026-12-11T10:05:10-07:00', '2026-12-11T10:05:10', 'America/Vancouver', 'carrier'],
      ['2026-12-10T19:10:20-07:00', '2026-12-10T19:10:20', 'America/Vancouver', 'carrier'],
      // The line's own arrival before them keeps its digits.
      [undefined, '2026-12-10T16:00:00', undefined, undefined],
    ]);
    expect(read).toMatchObject({ last_update: '2026-12-11T10:05:10-07:00', last_update_local: '2026-12-11T10:05:10' });
    // Elsewhere GOFO's scans are at their place's own digits.
    const calgary = reply([row('2026-12-10T18:10:20', 'Arrived at GOFO Regional Hub', 'Calgary', 'Alberta')]);
    expect(parseWhatsShip(calgary, NUMBER).events![0]).not.toHaveProperty('time');
  });

  it('dates a take-off on the clock of the airport it left when customs began in the landing\'s country ahead of it', () => {
    const local = (ProcessDate: string, TrackNodeCode: string, ProcessContent: string, ProcessCity = '', ProcessCountry = '') =>
      scan({ ProcessTimezone: null, ProcessDate, TrackNodeCode, ProcessContent, ProcessCity, ProcessCountry });
    const dated = (...rows: ReturnType<typeof local>[]) => dateLocalClocks('whatsship', parseWhatsShip(reply(rows), NUMBER)).events!
      .map(event => [event.provider_code, event.time, event.time_zone_basis]);
    const customs = local('2026-03-10T04:12:00', 'CUSTOMS_PROCESSING', 'Start Customs Clearence', 'CHICAGO, ILLINOIS', 'US');
    const landing = local('2026-03-12T17:20:00', 'MAIN_LINE_ARRIVE', 'International flight has arrived', 'CHICAGO, ILLINOIS', 'US');
    const flight = [local('2026-03-12T21:05:30', 'EXPORT CUSTOMS COMPLETE', 'Clearence processing completed - Export'),
      local('2026-03-12T22:40:10', 'MAIN_LINE_DEPART', 'International flight has departed')];
    expect(dated(local('2026-03-09T03:00:00', 'FIRST_MILE_DEPART', 'Departed from sort facility', 'NINGBO, ZHEJIANG'), customs, landing, ...flight)).toEqual([
      ['MAIN_LINE_ARRIVE', '2026-03-12T17:20:00-05:00', 'place'],
      ['MAIN_LINE_DEPART', '2026-03-12T22:40:10+08:00', 'neighbour'], ['EXPORT CUSTOMS COMPLETE', '2026-03-12T21:05:30+08:00', 'neighbour'],
      ['CUSTOMS_PROCESSING', '2026-03-10T04:12:00-05:00', 'place'], ['FIRST_MILE_DEPART', '2026-03-09T03:00:00+08:00', 'place'],
    ]);
    // With no place before the flight, the clock is China's.
    expect(dated(customs, landing, ...flight).slice(1, 3)).toEqual([
      ['MAIN_LINE_DEPART', '2026-03-12T22:40:10+08:00', 'carrier'], ['EXPORT CUSTOMS COMPLETE', '2026-03-12T21:05:30+08:00', 'carrier'],
    ]);
    // A row stored on the landing's clock keeps its wall clock, place, wording and code, so the scan finds it again.
    expect(sameInstantIdentityPolicy('whatsship', { supportsScanMatching: true })).toMatchObject({ matchWallClock: true });
  });

  it('keeps a delivery under the notice of its proof', () => {
    const result = parseWhatsShip(reply([
      scan({ ProcessDate: '2026-03-20T08:10:00', ProcessTimezone: 'UTC+01:00', TrackNodeCode: 'DELIVERY_ATTEMPT', ProcessContent: 'Out for delivery.' }),
      scan({ ProcessDate: '2026-03-20T11:30:20', ProcessTimezone: 'UTC+01:00', TrackNodeCode: 'DELIVERED', ProcessContent: 'Delivered.' }),
      scan({ ProcessDate: '2026-03-20T11:30:40', ProcessTimezone: 'UTC+01:00', TrackNodeCode: 'OTHER', ProcessContent: 'POD available' }),
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'DELIVERED', last_status_text: 'Delivered.',
      last_update: '2026-03-20T11:30:20+01:00', delivered_at: '2026-03-20T11:30:20+01:00' });
    expect(result.events![0]).toMatchObject({ provider_code: 'OTHER', description: 'POD available' });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('reads the step from the wording of a partner feed that names no scan code', () => {
    // The shape relayed for a partner's order: a numeric status, no node code, offset or place parts.
    const raw = (fields: Record<string, unknown>) => ({ ProcessDate: '2026-01-10T01:27:00', ProcessContent: 'Shipment information received',
      TrackingStatus: 10, ProcessLocation: null, ...fields });
    const result = parseWhatsShip(reply([raw({}), raw({ ProcessDate: '2026-01-11T19:10:00', ProcessContent: 'Shipment arrived at sorting center',
      TrackingStatus: 20 })]), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      last_status_text: 'Shipment arrived at sorting center', last_update: null, last_update_local: '2026-01-11T19:10:00' });
    expect(result).not.toHaveProperty('provider_code');
    expect(result.events).toEqual([
      { local_time: '2026-01-11T19:10:00', description: 'Shipment arrived at sorting center', stage: 'in_transit', stage_source: 'wording:language' },
      { local_time: '2026-01-10T01:27:00', description: 'Shipment information received', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    // The feed's wording the map records, as its status number reads it: 10 for the order data, 20 for movement.
    const moved = parseWhatsShip(reply([raw({}), raw({ ProcessDate: '2026-01-11T19:10:00', ProcessContent: 'Shipment arrived at facility', TrackingStatus: 20 }),
      raw({ ProcessDate: '2026-01-12T19:10:00', ProcessContent: 'Sent to next destination', TrackingStatus: 20 })]), NUMBER);
    expect(moved).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(moved.events!.map(event => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['registered', 'carrier_map']]);
    // So does the map when 17TRACK relays those rows under its own codes; a node code it lacks still reads nothing.
    for (const [code, wording, stage] of [['InfoReceived', 'shipment information received', 'registered'],
      ['InfoReceived', 'shipment arrived at facility', 'in_transit'], ['InTransit_Other', 'sent to next destination', 'in_transit']]) {
      expect(statusMap.stage(code!, wording!), wording).toBe(stage);
    }
    expect(statusMap.stage('UNSEEN_CODE', 'shipment arrived at facility')).toBeUndefined();
    // WhatsShip's own arrival at its origin facility after the partner feed moved the parcel is a hand-over on the way.
    const handed = parseWhatsShip(reply([raw({ ProcessTimezone: 'UTC+08:00' }),
      raw({ ProcessDate: '2026-01-11T19:10:00', ProcessTimezone: 'UTC+08:00', ProcessContent: 'Shipment arrived at facility', TrackingStatus: 20 }),
      raw({ ProcessDate: '2026-01-12T19:10:00', ProcessTimezone: 'UTC+08:00', ProcessContent: 'Sent to next destination', TrackingStatus: 20 }),
      scan({ ProcessDate: '2026-01-13T09:00:00', TrackNodeCode: 'FIRST_MILE_ARRIVE', ProcessContent: 'Arrived at origin facility' })]), NUMBER);
    expect(handed).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', provider_code: 'FIRST_MILE_ARRIVE' });
    expect(handed.events!.map(event => [event.provider_code ?? null, event.stage])).toEqual([
      ['FIRST_MILE_ARRIVE', 'in_transit'], [null, 'in_transit'], [null, 'in_transit'], [null, 'registered']]);
    // The parcel back with its sender after its way back, both worded without a code.
    const back = parseWhatsShip(reply([raw({ ProcessDate: '2026-01-14T09:00:00', ProcessContent: 'Returning to seller(【Exampletown】 …)', TrackingStatus: 20 }),
      raw({ ProcessDate: '2026-01-16T09:00:00', ProcessContent: 'Returned', TrackingStatus: 20 })]), NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(withReturnStates(back).events!.map(({ stage, return_state: state }) => [stage, state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
    // A delivery in wording alone stays on the scan's wall clock.
    const delivered = parseWhatsShip(reply([raw({ ProcessContent: 'Delivered' })]), NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', last_update_local: '2026-01-10T01:27:00' });
    expect(delivered.delivered_at).toBeUndefined();
    expect(parseWhatsShip(reply([raw({ ProcessContent: 'Synthetic unmapped step' })]), NUMBER)).toMatchObject({ status: 'unknown' });
  });

  it("reads a code-less line into the United States up to USPS's own scans, whose acceptance is a hand-over", () => {
    const row = (day: string, ProcessContent: string, TrackingStatus = 20) => ({ ProcessDate: `2026-01-${day}`, ProcessTimezone: 'UTC+00:00', ProcessContent, TrackingStatus, ProcessLocation: null });
    const result = parseWhatsShip(reply([row('10T11:00:00', 'Parcel Data Received', 10), row('12T09:00:01', 'Parcel received at Sorting Centre.'),
      row('12T09:00:03', 'Parcel information received', 10), row('14T08:10:00', 'Custom clearance completed'), row('15T10:20:00', 'Parcel has arrived at the airport'),
      row('15T13:30:00', 'Customs clearance agent received the shipment in destination country.'), row('16T02:40:00', 'Depart from the destination distribution center.'), row('16T21:50:00', 'In transit, Cargo is handed over to delivery network.'),
      row('17T01:15:00', 'Accepted at USPS Facility'), row('17T03:25:00', 'Arrived at USPS Facility'), row('17T06:35:00', 'Departed USPS Facility')]), NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.map(event => event.stage)).toEqual([...Array<string>(8).fill('in_transit'), 'registered', 'in_transit', 'registered']);
    expect(result.events!.every(event => event.stage_source === 'carrier_map')).toBe(true);
  });

  it('reads a code-less feed dated with a space between the day and the time as its wall clock', () => {
    const raw = (ProcessDate: string, ProcessContent: string) => ({ ProcessDate, ProcessContent, TrackingStatus: 20, ProcessLocation: null });
    const result = parseWhatsShip(reply([raw('2026-01-10 01:27:00', 'Shipment information received'),
      raw('2026-01-10 18:02:00', 'scanned in Warehouse'), raw('2026-01-11 03:40:00', 'The Package Is Ready for Shipped Out'),
      raw('2026-01-11 09:15:00', 'Waiting for flight loading information'), raw('2026-01-12 06:30:00', 'Arrived at departure transport hub')]), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null, last_update_local: '2026-01-12T06:30:00' });
    expect(result.events!.map(event => [event.local_time, event.stage, event.stage_source])).toEqual([
      ['2026-01-12T06:30:00', 'in_transit', 'carrier_map'], ['2026-01-11T09:15:00', 'in_transit', 'carrier_map'],
      ['2026-01-11T03:40:00', 'in_transit', 'carrier_map'], ['2026-01-10T18:02:00', 'accepted', 'carrier_map'],
      ['2026-01-10T01:27:00', 'registered', 'carrier_map']]);
    expect(parseWhatsShip(reply([scan({ ProcessDate: '2026-01-10 09:00:00' })]), NUMBER).last_update).toBe('2026-01-10T09:00:00+08:00');
    for (const ProcessDate of ['2026-01-10 T09:00:00', '2026-01-10 09:00', '2026-01-10 9:00:00']) {
      expect(() => parseWhatsShip(reply([scan({ ProcessDate })]), NUMBER), ProcessDate).toThrow(SchemaError);
    }
  });

  it('reads an offset written behind the clock in bare hours', () => {
    const raw = (ProcessDate: string, ProcessContent: string) => ({ ProcessDate, ProcessContent, TrackingStatus: 20, ProcessLocation: 'Synthetic Hub' });
    const result = parseWhatsShip(reply([raw('2026-01-10 01:27:00 8', 'Shipment information received'),
      raw('2026-01-12 06:30:00 11', 'Arrived at airport'), raw('2026-01-12 07:30:00 -5', 'Delivered')]), NUMBER);
    expect(result.events!.map(event => [event.time, event.location])).toEqual([['2026-01-12T07:30:00-05:00', 'Synthetic Hub'],
      ['2026-01-12T06:30:00+11:00', 'Synthetic Hub'], ['2026-01-10T01:27:00+08:00', 'Synthetic Hub']]);
    for (const ProcessDate of ['2026-01-10 09:00:00 15', '2026-01-10 09:00:00 800', '2026-01-10 09:00:00 x']) {
      expect(() => parseWhatsShip(reply([scan({ ProcessDate })]), NUMBER), ProcessDate).toThrow(SchemaError);
    }
  });

  it('keeps the place of a round and a delivery only when a scan on the way names it', () => {
    const raw = (ProcessDate: string, TrackNodeCode: string, ProcessContent: string, ProcessLocation: string) =>
      scan({ ProcessDate, TrackNodeCode, ProcessContent, ProcessCity: '', ProcessProvince: '', ProcessCountry: '', ProcessLocation });
    const places = (door: string) => parseWhatsShip(reply([raw('2026-01-10T09:00:00', 'IN_TRANSIT_CARRIER', 'Arrived at GOFO Delivery Station', 'Los Angeles'),
      raw('2026-01-10T10:00:00', 'DELIVERY_ATTEMPT', 'Out for Delivery', door), raw('2026-01-10T11:00:00', 'DELIVERED', 'Delivered, Door/Yard', door)]), NUMBER)
      .events!.map(({ stage, location }) => [stage, location]);
    expect(places('LOS ANGELES')).toEqual([['delivered', 'LOS ANGELES'], ['out_for_delivery', 'LOS ANGELES'], ['in_transit', 'Los Angeles']]);
    expect(places('12 Synthetic Street, Los Angeles')).toEqual([['delivered', undefined], ['out_for_delivery', undefined], ['in_transit', 'Los Angeles']]);
  });

  it('takes the city the numbered feed writes behind its site for a scan without a place of its own', () => {
    const row = (minute: string, TrackNodeCode: string, ProcessContent: string, ProcessCountry = '') =>
      scan({ ProcessDate: `2026-01-10T09:${minute}:00`, TrackNodeCode, ProcessContent, ProcessCountry });
    const words = 'Express Has Been Loaded and Ready to Be Sent to the next Station.';
    expect(parseWhatsShip(reply([row('01', '30', `[ Synthetic Operation Center, , ] ${words}`), row('02', '30', `[Synthetic Hub, Ezhou City, ] ${words}`),
      row('03', '649', '[GB] Express Transfer, Please Wait Patiently', 'GB'), row('04', '204', '[Synthetic Depot, Synthetic Lane, GB] on Delivery')]), NUMBER)
      .events!.map(({ location }) => location)).toEqual([undefined, 'GB', 'Ezhou City', undefined]);
  });

  it('uses comparable source order for a mixed local and explicit-offset feed', () => {
    const result = parseWhatsShip(reply([
      scan(),
      scan({ ProcessDate: '2026-01-11T09:00:00', ProcessTimezone: null, ProcessContent: 'Unresolved local milestone' }),
      scan({ ProcessDate: '2026-01-12T09:00:00', ProcessContent: 'Newest known instant' }),
    ]), NUMBER);
    expect(result.events!.map(event => event.description)).toEqual(['Newest known instant', 'Unresolved local milestone', 'Shipment information received']);
    expect(result.events![1]).toHaveProperty('local_time', '2026-01-11T09:00:00');
    expect(() => parseWhatsShip(reply([scan(), scan({ ProcessTimezone: null })]), NUMBER)).toThrow(IndeterminateError);
  });

  it('dates the order data of the feed without node codes in China beside a first scan that states its offset', () => {
    const row = (ProcessDate: string, ProcessContent: string) => ({ ProcessDate, ProcessContent });
    const order = row('2026-01-10 17:00:05', 'Shipment information received');
    const collected = row('2026-01-10T09:00:30Z', 'Package has been picked up');
    for (const rows of [[order, collected], [collected, order]]) {
      const result = parseWhatsShip(reply(rows), NUMBER);
      expect(result).toMatchObject({ status: 'in_transit', last_update: '2026-01-10T09:00:30Z' });
      expect(result.events!.map(({ stage, stage_source, local_time, time }) => [stage, stage_source, local_time ?? time])).toEqual([
        ['accepted', 'carrier_map', '2026-01-10T09:00:30Z'], ['registered', 'carrier_map', '2026-01-10T17:00:05']]);
    }
    // A minute before the order data by the instant, whatever the digits say.
    expect(parseWhatsShip(reply([row('2026-01-10T08:59:00Z', 'Package has been picked up'), order]), NUMBER).events!.map(({ stage }) => stage)).toEqual(['registered', 'accepted']);
    // Another row without an offset can be from anywhere.
    expect(() => parseWhatsShip(reply([row('2026-01-10 17:00:05', 'Shipment processing at facility.'), collected]), NUMBER)).toThrow(IndeterminateError);
  });

  it('accepts agreeing explicit offsets and rejects contradictory row labels', () => {
    expect(parseWhatsShip(reply([scan({ ProcessDate: '2026-01-10T09:00:00+08:00' })]), NUMBER).last_update).toBe('2026-01-10T09:00:00+08:00');
    expect(parseWhatsShip(reply([scan({ ProcessDate: '2026-01-10T09:00:00Z', ProcessTimezone: 'UTC+00:00' })]), NUMBER).last_update).toBe('2026-01-10T09:00:00Z');
    expect(() => parseWhatsShip(reply([scan({ ProcessDate: '2026-01-10T09:00:00-07:00' })]), NUMBER)).toThrow(SchemaError);
  });

  it('rejects malformed dates, clocks, offsets and typed scan fields', () => {
    for (const fields of [
      { ProcessDate: '2026-02-30T09:00:00' }, { ProcessDate: '2026-01-10T24:00:00' }, { ProcessDate: '2026-01-10T09:60:00' },
      { ProcessDate: '2026-01-10' }, { ProcessDate: 'tomorrow' }, { ProcessDate: '' }, { ProcessDate: 123 },
      { ProcessTimezone: 'UTC+14:01' }, { ProcessTimezone: 'UTC+15:00' }, { ProcessTimezone: 'UTC+08:60' },
      { ProcessTimezone: 'America/Los_Angeles' }, { ProcessTimezone: 8 }, { ProcessDate: '2026-01-10T09:00:00+99:00' },
      { TrackNodeCode: '' }, { TrackNodeCode: 10 }, { ProcessContent: '' }, { ProcessContent: 'x'.repeat(2_001) },
      { ProcessCity: { name: 'invalid' } },
    ]) expect(() => parseWhatsShip(reply([scan(fields)]), NUMBER)).toThrow(SchemaError);
  });

  it('uses the local-carrier handoff as transit and requires explicit delivery-round wording', () => {
    const handoff = parseWhatsShip(reply([scan({ TrackNodeCode: 'TRANSITHUB_ARRIVE', ProcessContent: 'Delivered to local carrier' })]), NUMBER);
    expect(handoff).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(handoff.delivered_at).toBeUndefined();
    expect(whatsShipStatus('DELIVERY_ATTEMPT', 'Out for Delivery')).toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    expect(whatsShipStatus('DELIVERY_ATTEMPT', 'Your shipment is out for delivery')).toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    expect(whatsShipStatus('DELIVERY_ATTEMPT', 'The parcel is expected to be delivered during the day.')).toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    expect(whatsShipStatus('DELIVERY_ATTEMPT', 'Delivery attempt failed, recipient unavailable')).toEqual({ status: 'exception', stage: 'failed_attempt' });
    expect(whatsShipStatus('DELIVERY_ATTEMPT', 'Delivery attempt')).toBeUndefined();
    expect(whatsShipStatus('DELIVERY_ATTEMPT', 'Delivery attempt scheduled')).toBeUndefined();
    expect(whatsShipStatus('DELIVERED', 'Your shipment has been delivered successfully')).toEqual({ status: 'delivered', stage: 'delivered' });
    expect(whatsShipStatus('DELIVERED', 'The package has been Arrived at the mailbox.')).toEqual({ status: 'delivered', stage: 'delivered' });
    expect(whatsShipStatus('DELIVERED', 'Delivered consignee: Example Person')).toEqual({ status: 'delivered', stage: 'delivered' });
    expect(whatsShipStatus('DELIVERED', 'Delivered consignee:')).toBeUndefined();
    expect(whatsShipStatus('AWAITING_PICKUP', 'Prepared for Self-collecting by Consignee')).toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    expect(whatsShipStatus('DELIVERED', 'Your shipment has been delivered to local carrier')).toBeUndefined();
    expect(whatsShipStatus('DELIVERED', 'Delivered to local carrier')).toBeUndefined();
    expect(whatsShipStatus('DELIVERED', 'Not delivered')).toBeUndefined();
  });

  it('does not inherit an older delivery or a summary code for an unknown newest scan', () => {
    const result = parseWhatsShip(reply([
      scan({ TrackNodeCode: 'DELIVERED', ProcessContent: 'Delivered, Door/Yard.' }),
      scan({ ProcessDate: '2026-01-11T09:00:00', TrackNodeCode: 'UNSEEN_CODE', ProcessContent: 'Synthetic unclassified milestone' }),
    ]), NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Synthetic unclassified milestone', last_update: '2026-01-11T09:00:00+08:00' });
    expect(result.current_stage).toBeUndefined();
    expect(result.events![0]!.stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
    expect(result.events![1]!.stage).toBe('delivered');
  });

  it('never treats the envelope timestamp as a scan clock or estimate', () => {
    const data = reply();
    const result = parseWhatsShip(data, NUMBER);
    expect(result.last_update).toBe('2026-01-10T09:00:00+08:00');
    expect(result.expected_delivery).toBeNull();
    expect(JSON.stringify(result)).not.toContain(data.TimeStamp);
    expect(() => parseWhatsShip(reply([scan({ ProcessDate: undefined })]), NUMBER)).toThrow(SchemaError);
  });

  it('names the last mile by its number and the name beside it, or by the number alone', () => {
    const next = (fields: Record<string, unknown>) => {
      const data = reply(); Object.assign(data.Item, { TrackingNumber: '' }, fields);
      const { delivery_carrier: carrier, delivery_tracking_number: number } = parseWhatsShip(data, NUMBER);
      return [carrier, number];
    };
    const gofo = `GFUS0${'1'.repeat(13)}`; const swiftx = `SWX${'4'.repeat(18)}`; const usps = `94${'0'.repeat(19)}9`;
    expect(next({ TrackingNumber: gofo, ProviderName: 'GOFO Express', CarrierName: 'GOFO Express' })).toEqual(['gofo', gofo]);
    expect(next({ TrackingNumber: swiftx, ProviderName: 'US SWIFTX' })).toEqual(['swiftx', swiftx]);
    // A line that ships under USPS's label, its barcode with the ZIP code in front.
    expect(next({ TrackingNumber: `42090210${usps}`, ProviderName: 'SFYD Express' })).toEqual(['usps', usps]);
    // A shape several carriers share, under a name that says no country.
    expect(next({ TrackingNumber: '12345678901', ProviderName: 'gls' })).toEqual([undefined, '12345678901']);
    for (const TrackingNumber of ['', null, NUMBER, 'pending', 42]) expect(next({ TrackingNumber, ProviderName: 'GOFO Express' }), String(TrackingNumber)).toEqual([undefined, undefined]);
  });

  it('projects no proof URLs, contacts, parties or aliases', () => {
    const data = reply([scan({ TrackNodeCode: 'DELIVERED', ProcessContent: 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 555 010-1234 or help@example.invalid',
      POD: 'https://example.invalid/private-proof', RecipientName: 'Synthetic Recipient', ProcessLocation: 'Private street address' })]);
    Object.assign(data.Item, { POD: 'https://example.invalid/proof', PODs: ['https://example.invalid/proof-two'],
      ProviderName: 'GOFO Express', ProviderTelephone: '+1 555 010-1234', SenderName: 'Synthetic Sender', ReceiverName: 'Synthetic Recipient',
      ReceiverAddress: 'Private street address', CreatedBy: 'private-account', ProviderSite: 'https://example.invalid/partner' });
    const result = parseWhatsShip(data, NUMBER);
    expect(result.last_status_text).toBe('Delivered, Door/Yard.');
    expect(result.events![0]!.description).toBe('Delivered, Door/Yard.');
    const serialized = JSON.stringify(result);
    for (const privateText of ['example.invalid', '555', 'Synthetic Recipient', 'Synthetic Sender', 'Private street', 'private-account',
      data.Item.WayBillNumber, data.Item.PackageNumber, NUMBER]) expect(serialized).not.toContain(privateText);
    for (const field of ['canonical_tracking_number', 'international_tracking_number',
      'signed_by', 'receiver_name', 'receiver_address', 'sender_name']) expect(result).not.toHaveProperty(field);
  });

  it('retains the newest hundred unique events and declares truncation', () => {
    const rows = Array.from({ length: 101 }, (_, index) => scan({ ProcessDate: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString().slice(0, 19),
      ProcessContent: `Synthetic scan ${index}` }));
    const result = parseWhatsShip(reply(rows), NUMBER);
    expect(result.events).toHaveLength(100);
    expect(result.events![0]!.description).toBe('Synthetic scan 100');
    expect(result.events!.at(-1)!.description).toBe('Synthetic scan 1');
    expect(result.history_truncated).toBe(true);
    expect(parseWhatsShip(reply([...rows.slice(0, 100), rows[0]!]), NUMBER).history_truncated).toBeUndefined();
    expect(() => parseWhatsShip(reply(Array.from({ length: 501 }, () => scan())), NUMBER)).toThrow(SchemaError);
  });

  it('maps all catalogued public wording by the same conservative status function', () => {
    for (const entry of statuses.entries) {
      expect(whatsShipStage(entry.code ?? null, entry.wording)).toBe(entry.stage);
      expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase())).toBe(entry.stage);
    }
    expect(statusMap.stage('UNSEEN_CODE', 'Delivered')).toBeUndefined();
    // A partner's rows without a code: the parcel at its pickup point, then collected there.
    expect(statusMap.stage(null, 'ARRIVED AT PICKUP POINT')).toBe('ready_for_pickup');
    expect(statusMap.stage(null, 'Delivered')).toBe('delivered');
    expect(statusMap.stage(null, 'Delivered to the forwarder')).toBeUndefined();
    // The loading for the next station reads whatever place it names in brackets.
    expect(statusMap.stage('30', '[ example business point, , ] express has been loaded and ready to be sent to the next station.')).toBe('in_transit');
    // The flight's departure stays in transit when the place in brackets is a customs declaration group.
    expect(statusMap.stage('105', '[example port customs declaration express group, example city, ] flight departure')).toBe('in_transit');
    expect(statusMap.stage('105', 'flight departure')).toBeUndefined();
    expect(statusMap.stage('106', '[example airfreight team, gb] flight landing')).toBe('in_transit');
    expect(statusMap.stage('30', '[uk] the express has been loaded and ready to be sent to the next station.')).toBe('in_transit');
    // The delivery round under the destination country's code, then the recipient's signature.
    expect(statusMap.stage('204', '[gb] on delivery')).toBe('out_for_delivery');
    expect(statusMap.stage('80', 'signed')).toBe('delivered');
    // An Australian last mile's rows, whatever places they name in Chinese brackets.
    expect(statusMap.stage(null, '【example city center】parcel shipped to【example ds】.')).toBe('in_transit');
    expect(statusMap.stage(null, '【example ds】dispatch task assigned to da.')).toBe('in_transit');
    expect(statusMap.stage(null, 'parcel shipped to【example ds】.')).toBeUndefined();
  });

  it("reads a partner feed's way from its facility through the export release to the flight as in transit", () => {
    for (const description of ['Shipment departed from facility', 'Shipment packed and sent to next destination', 'The shipment is in domestic transit',
      'Destination country customs clearance completed', 'Arrived at GOFO Regional Hub', 'Loaded on Vehicle', 'Departed GOFO Regional Hub',
      'Export Released', 'The shipment has cleared customs and is en route to the airport', 'Flight Departed', 'CONSIGNMENT RECEIVED AT TRANSIT POINT']) {
      expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The line whose rows are worded as JCH's: from the order and the collection to the customs warehouse and the hand-over.
    for (const [stage, ...wordings] of [['registered', 'Your package is being prepared by the sender and will be handed over to us soon'],
      ['accepted', 'Item has been collected'], ['customs', 'Inbound to customs temporary warehouse', 'The cargo is being counted in the customs warehouse.'],
      ['in_transit', 'Item inbound in sorting center.', 'Arrive at international airport to abroad', 'Connecting flights flight takeoff',
        'NOA-Notification of arrival from GHA', 'Released From Import Customs', 'Prepared for last mile handover', 'Delivery to local courier',
        'Arrived at sorting center', 'Arrived at the sorting center', 'Departed from the sorting center', 'Arrived in your region', 'Preparing for delivery',
        // SwiftX's scans in the United States, then iMile's in Italy.
        'Arrived at Origin Hub', 'Departed Destination Hub', 'Arrived At Warehouse', 'Received.', 'Arrived.'],
      ['out_for_delivery', 'Out for delivery with the courier']] as const) {
      for (const description of wordings) {
        expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      }
    }
    expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description: 'Under Clearance' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description: 'Picked up' })).toEqual({ kind: 'mapped', stage: 'accepted' });
  });

  it("reads JiaYou's line to Canada as JiaYou's map does, and dates Canada Post's copied notice on Toronto's clock", () => {
    const row = (ProcessDate: string, ProcessContent: string, ProcessCountry = '') =>
      scan({ ProcessDate, ProcessTimezone: '+08:00', TrackNodeCode: undefined, ProcessContent, ProcessCountry });
    const notice = row('2026-01-13T02:10:05', 'Electronic information submitted by shipper');
    const rows = [row('2026-01-10T09:00:00', 'The package has arrived at the warehouse and scanning is complete'),
      row('2026-01-10T09:00:03', 'New tracking number assigned 0000000000000000'), row('2026-01-10T15:30:00', 'The package has been sorted and sent from the warehouse'),
      row('2026-01-11T08:00:00', 'Your parcel arrives at the airport of the country of origin'),
      row('2026-01-12T10:00:00', 'Your parcel is expected to take off at 2026-01-13 20:00:00'),
      row('2026-01-12T10:01:00', 'Your parcel is expected to arrive at the destination airport at 2026-01-14 09:00:00'), notice,
      row('2026-01-13T20:05:00', 'Your parcel is being sent to destination airport'), row('2026-01-14T09:20:00', 'Your parcel has arrived at the destination airport', 'Canada'),
      row('2026-01-14T21:00:00', 'The freight station has issued a pick-up notice', 'Canada'), row('2026-01-14T22:00:00', 'Your parcel has been collected from the airline', 'Canada')];
    const result = parseWhatsShip(reply(rows), NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_update_local: '2026-01-14T22:00:00' });
    expect(result.events!.map(({ time, local_time: local, stage, stage_source: source }) => [(time ?? local)!.slice(5, 16), stage, source]).reverse()).toEqual([
      ['01-10T09:00', 'accepted', 'carrier_map'], ['01-10T09:00', undefined, undefined], ['01-10T15:30', 'in_transit', 'carrier_map'], ['01-11T08:00', 'in_transit', 'carrier_map'],
      ['01-12T10:00', undefined, undefined], ['01-12T10:01', undefined, undefined], ['01-13T02:10', 'registered', 'carrier_map'], ['01-13T20:05', 'in_transit', 'carrier_map'],
      ['01-14T09:20', 'in_transit', 'carrier_map'], ['01-14T21:00', 'in_transit', 'carrier_map'], ['01-14T22:00', 'in_transit', 'carrier_map']]);
    for (const description of ['Item was released by Customs and is now with Canada Post for processing',
      'Your package has been handed over to the courier supplier', 'Item processed']) {
      expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The card Canada Post's round left is the missed visit it is in Canada Post's own answer.
    expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description: 'Notice card left indicating where and when to pick up item' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    const dated = (from: Record<string, unknown>[]) => parseWhatsShip(reply(from), NUMBER).events!.find(({ description }) => description === 'Electronic information submitted by shipper');
    expect(dated(rows)).toMatchObject({ time: '2026-01-13T02:10:05-05:00', time_zone: 'America/Toronto', time_zone_basis: 'carrier' });
    // On another line, or with another offset, the notice keeps what the feed says.
    expect(dated([rows[0]!, notice])!.time).toBe('2026-01-13T02:10:05+08:00');
    expect(dated([...rows.slice(0, 2), { ...notice, ProcessTimezone: '-08:00' }])!.time).toBe('2026-01-13T02:10:05-08:00');
    // A list that also holds a row without an offset is read in the feed's order, which the moved notice would leave behind the next row.
    const mixed = [...rows.slice(0, 7), row('2026-01-13T10:00:00', 'Your parcel arrives at the airport of the country of origin'), ...rows.slice(7),
      { ...row('2026-01-15T09:00:00', 'Item processed'), ProcessTimezone: '' }];
    expect(dated(mixed)!.time).toBe('2026-01-13T02:10:05+08:00');
    // The number and the booked flight are left without a stage on purpose; other words about a number stay unread.
    for (const description of ['New tracking number assigned 0000000000000000', 'Your parcel is expected to take off at 2026-01-13 20:00:00',
      'Your parcel is expected to arrive at the destination airport at 2026-01-14 09:00:00']) {
      expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description }), description).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage') });
    }
    expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description: 'Tracking number changed' })).toEqual({ kind: 'unknown' });
  });

  it("keeps the wall clock of the rows JiaYou's feed copies in Canada, without China's offset", () => {
    const row = (ProcessDate: string, ProcessContent: string, ProcessCountry = '') =>
      scan({ ProcessDate, ProcessTimezone: '+08:00', TrackNodeCode: undefined, ProcessContent, ProcessCountry });
    const rows = [row('2026-01-10T09:00:00', 'The package has arrived at the warehouse and scanning is complete'),
      row('2026-01-10T09:00:03', 'New tracking number assigned 0000000000000000'), row('2026-01-13T20:05:00', 'Your parcel is being sent to destination airport'),
      row('2026-01-14T09:20:00', 'Your parcel has arrived at the destination airport', 'Canada'), row('2026-01-14T22:00:00', 'Your parcel has been collected from the airline', 'Canada'),
      row('2026-01-14T18:41:10', 'Item was released by Customs and is now with Canada Post for processing'),
      row('2026-01-15T03:12:25', 'Your package has been handed over to the courier supplier'), row('2026-01-15T03:14:25', 'Item processed')];
    const read = (from: Record<string, unknown>[]) => {
      const data = reply(from);
      data.Item.CountryCode = 'CA';
      return finishAdapterAnswer('whatsship', parseWhatsShip(data, NUMBER));
    };
    const result = read(rows);
    // The offices' towns are not named, so Canada's main clock dates the rows.
    expect(result.events!.slice(0, 4).map(({ local_time: local, time, time_zone_basis: basis }) => [local ?? null, time, basis ?? null])).toEqual([
      ['2026-01-15T03:14:25', '2026-01-15T03:14:25-05:00', 'destination'], ['2026-01-15T03:12:25', '2026-01-15T03:12:25-05:00', 'destination'],
      ['2026-01-14T22:00:00', '2026-01-14T22:00:00-05:00', 'place'], ['2026-01-14T18:41:10', '2026-01-14T18:41:10-05:00', 'destination']]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Item processed', last_update: '2026-01-15T03:14:25-05:00' });
    // Another offset or a scan code is the feed's own, and so are such words on another line.
    expect(read([...rows.slice(0, 5), { ...rows[5]!, ProcessTimezone: '-08:00' }]).events![1]!.time).toBe('2026-01-14T18:41:10-08:00');
    expect(read([rows[0]!, ...rows.slice(2)]).events!.find(({ description }) => description === 'Item processed')!.time).toBe('2026-01-15T03:14:25+08:00');
    // The rows before the flight are JiaYou's own, on China's clock.
    expect(read(rows.slice(0, 5)).events!.map(({ time }) => time!.slice(-6))).toEqual(['-05:00', '-05:00', '+08:00', '+08:00', '+08:00']);
  });

  it("dates the notices of the lines that deliver for JiaYou in Canada, and lists a landing after its take-off", () => {
    const row = (ProcessDate: string, ProcessContent: string, ProcessCountry = '') =>
      scan({ ProcessDate, ProcessTimezone: '+08:00', TrackNodeCode: undefined, ProcessContent, ProcessCountry });
    const uniuni = row('2026-01-11T03:15:42', 'Shipping information received. Your parcel is on its way to UniUni for delivery to you');
    const nb = row('2026-01-10T22:15:41', 'shipment data generated in NB system');
    const rows = [nb, row('2026-01-11T02:10:00', 'The package has arrived at the warehouse and scanning is complete'), uniuni,
      row('2026-01-13T06:40:00', "Your parcel's electronic customs clearance data has been approved by CBSA", 'Canada'),
      row('2026-01-13T20:30:00', 'Your parcel has arrived at the destination airport', 'Canada'), row('2026-01-14T00:20:00', 'Your parcel is being sent to destination airport'),
      row('2026-01-14T16:05:00', 'Your parcel has been collected from the airline', 'Canada'), row('2026-01-14T17:25:00', 'Your parcel has arrived at customs inbound warehouse')];
    const read = (from: Record<string, unknown>[]) => {
      const data = reply(from);
      data.Item.CountryCode = 'CA';
      return finishAdapterAnswer('whatsship', parseWhatsShip(data, NUMBER));
    };
    const result = read(rows);
    expect(result).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map', last_update: '2026-01-14T17:25:00-05:00' });
    expect(result.events!.map(({ time, stage }) => [time, stage]).reverse()).toEqual([['2026-01-11T02:10:00+08:00', 'accepted'],
      ['2026-01-10T22:15:41-05:00', undefined], ['2026-01-11T03:15:42Z', undefined], ['2026-01-13T06:40:00-05:00', 'in_transit'], ['2026-01-14T00:20:00+08:00', 'in_transit'],
      ['2026-01-13T20:30:00-05:00', 'in_transit'], ['2026-01-14T16:05:00-05:00', 'in_transit'], ['2026-01-14T17:25:00-05:00', 'customs']]);
    // Neighbour Express's notice also comes on UTC; without UniUni's beside it nothing tells which, and it keeps what the feed says.
    const notice = (from: Record<string, unknown>[]) => read(from).events!.find(({ description }) => description === nb.ProcessContent)!.time;
    expect(notice([rows[1]!, uniuni, { ...nb, ProcessDate: '2026-01-11T03:15:50' }])).toBe('2026-01-11T03:15:50Z');
    expect(notice(rows.slice(0, 2))).toBe('2026-01-10T22:15:41+08:00');
    // The release that comes before the collection, and the rows from JiaYou's older words for the collection on, are in Canada
    // too. A flight's booking is written in China, whatever country its row names.
    const released = 'Your parcel has been released by customs';
    const older = read([...rows.slice(0, 6), row('2026-01-14T09:10:00', released), row('2026-01-14T16:05:00', 'Your parcel had been recovery from Airline', 'Canada')]);
    expect(older.events!.slice(0, 4).map(({ time }) => time)).toEqual(['2026-01-14T16:05:00-05:00', '2026-01-14T09:10:00-05:00', '2026-01-13T20:30:00-05:00', '2026-01-14T00:20:00+08:00']);
    const later = read([...rows.slice(0, 6), row('2026-01-14T16:05:00', 'Your parcel had been recovery from Airline'), row('2026-01-14T17:25:00', 'Your parcel has arrived at customs inbound warehouse')]);
    expect(later.events!.slice(0, 2).map(({ time }) => time)).toEqual(['2026-01-14T17:25:00-05:00', '2026-01-14T16:05:00-05:00']);
    const booked = row('2026-01-12T10:01:00', 'Your parcel is expected to arrive at the destination airport at 2026-01-14 09:00:00', 'Canada');
    expect(read([...rows.slice(0, 3), booked, ...rows.slice(4)]).events!.find(({ description }) => description === booked.ProcessContent)!.time).toBe('2026-01-12T10:01:00+08:00');
    for (const { ProcessContent: description } of [uniuni, nb]) {
      expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description: String(description) })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage') });
    }
    // A Dutch last mile that does not have the parcel yet.
    expect(statusMapAnswer({ carrier: 'whatsship', providerCode: null, description: 'Shipment not yet received or processed' })).toEqual({ kind: 'mapped', stage: 'registered' });
  });

  it("reads the numbered feed's rounds as out for delivery and the signature after them as the delivery", () => {
    const row = (date: string, code: string, content: string) => scan({ ProcessDate: date, ProcessTimezone: 'UTC+01:00', TrackNodeCode: code, ProcessContent: content });
    const rounds = [row('2026-01-12T09:00:00', '649', '[GB] Express Transfer, Please Wait Patiently'), row('2026-01-13T08:30:00', '204', '[GB] on Delivery'),
      row('2026-01-14T08:00:00', '204', '[GB] on Delivery')];
    expect(parseWhatsShip(reply(rounds), NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    const signed = parseWhatsShip(reply([...rounds, row('2026-01-14T15:00:00', '80', 'Signed')]), NUMBER);
    expect(signed).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', delivered_at: '2026-01-14T15:00:00+01:00' });
    expect(signed.events!.map(event => [event.provider_code, event.stage])).toEqual([
      ['80', 'delivered'], ['204', 'out_for_delivery'], ['204', 'out_for_delivery'], ['649', 'in_transit']]);
  });

  it("reads who took the parcel from DPD's delivery, for its owner alone", () => {
    const words = (ProcessContent: string) => parseWhatsShip(reply([scan({ ProcessDate: '2026-01-14T15:00:00', TrackNodeCode: 'DELIVERED', ProcessContent }), scan()]), NUMBER);
    const taken = words('Delivered consignee: Example Person');
    expect(taken).toMatchObject({ current_stage: 'delivered', signed_by: 'Example Person', last_status_text: 'Delivered consignee: Example Person' });
    expect(viewerText(taken)).not.toContain('Example Person');
    expect(words('Delivered.')).not.toHaveProperty('signed_by');
  });

  it('reads the export clearance done at origin as transit, not customs', () => {
    const rows = [scan({ ProcessDate: '2026-01-11T09:00:00', TrackNodeCode: 'EXPORT CUSTOMS COMPLETE', ProcessContent: 'Clearence processing completed - Export' }),
      scan({ ProcessDate: '2026-01-10T09:00:00', TrackNodeCode: 'ARRIVE_ORIN_CUSTOMS', ProcessContent: 'The country of origin commences customs declaration.' })];
    expect(parseWhatsShip(reply(rows), NUMBER).events![0]).toMatchObject({ provider_code: 'EXPORT CUSTOMS COMPLETE', stage: 'in_transit', stage_source: 'carrier_map' });
    for (const code of ['EXPORT CUSTOMS COMPLETE', 'EXPORT_CUSTOMS_COMPLETE']) {
      expect(statusMap.stage(code, 'clearence processing completed - export'), code).toBe('in_transit');
    }
  });
});
