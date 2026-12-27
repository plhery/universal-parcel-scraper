import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, NovaPoshtaTracker } from './adapter.js';
import { novaPoshtaBranchStreet, parseNovaPoshta, parseNovaPoshtaHistory } from './parser.js';
import { novaPoshtaPoint, novaPoshtaPointHours } from './points.js';
import { statusMap } from './status.js';
const NUMBER = '59099999999980';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const history = () => JSON.parse(readFileSync(new URL('./fixtures/history-delivered.json', import.meta.url), 'utf8'));

describe('Nova Poshta summary parser', () => {
  it('retains a receipt summary without inventing movement history', () => {
    const result = parseNovaPoshta(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', summary_only: true,
      delivered_at: '2026-01-03T12:00:00+02:00', last_update: '2026-01-03T12:00:00+02:00', events: [] });
    expect(JSON.stringify(result)).not.toContain('PRIVATE-SYNTHETIC');
  });
  it('names the recipient’s branch while the parcel waits there', () => {
    const value = fixture(); value.data[0].StatusCode = '7'; value.data[0].Status = 'Прибув на відділення';
    expect(parseNovaPoshta(value, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup',
      pickup_point: 'Відділення №2, Зразкове місто, вул. Прикладна, 2' });
    expect(parseNovaPoshta(fixture(), NUMBER)).not.toHaveProperty('pickup_point');
  });
  it('reads the weighed weight, the town and the arrival still planned, and a receipt written with dots', () => {
    const value = fixture();
    Object.assign(value.data[0], { StatusCode: '5', Status: 'On the way', FactualWeight: '0.61', DocumentWeight: 0.79,
      CityRecipient: 'Sample Town ', ScheduledDeliveryDate: '03-01-2026 17:00:00', DateScan: '19:02 02.01.2026' });
    expect(parseNovaPoshta(value, NUMBER)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-03T17:00:00+02:00',
      weight_kg: 0.61, receiver_address: 'Sample Town' });
    expect(viewerText(parseNovaPoshta(value, NUMBER))).not.toContain('Sample Town');
    value.data[0].DateScan = '08:00 04.01.2026';
    expect(parseNovaPoshta(value, NUMBER)).not.toHaveProperty('expected_delivery');
    Object.assign(value.data[0], { StatusCode: '9', RecipientDateTime: '03.01.2026 12:00:00' });
    expect(parseNovaPoshta(value, NUMBER)).toMatchObject({ delivered_at: '2026-01-03T12:00:00+02:00' });
    // The partner abroad delivered hours before Nova Poshta wrote it down.
    value.data[0].InternationalDeliveryType = 'Export';
    expect(parseNovaPoshta(value, NUMBER)).toMatchObject({ status: 'delivered', last_update: null });
  });
  it('does not date transit from booking or metadata refresh', () => {
    const value = fixture(); value.data[0].StatusCode = '5'; value.data[0].Status = 'In transit';
    expect(parseNovaPoshta(value, NUMBER)).toMatchObject({ status: 'in_transit', last_update: null, events: [] });
    expect(parseNovaPoshta(value, NUMBER).delivered_at).toBeUndefined();
  });
  it('reads the statuses of the API reference that no parcel has shown', () => {
    const read = (StatusCode: string, Status: string) => {
      const value = fixture(); Object.assign(value.data[0], { StatusCode, Status });
      return parseNovaPoshta(value, NUMBER);
    };
    expect(read('111', "Невдала спроба доставки через відсутність Одержувача на адресі або зв'язку з ним"))
      .toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(read('112', 'Дата доставки перенесена Одержувачем')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(read('12', 'Нова Пошта комплектує ваше відправлення')).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });
  it('preserves unknown codes and invalid receipt clocks', () => {
    const value = fixture(); value.data[0].StatusCode = 'NEW';
    const result = parseNovaPoshta(value, NUMBER); expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined();
    value.data[0].StatusCode = '9'; value.data[0].RecipientDateTime = '30-02-2026 12:00:00';
    expect(parseNovaPoshta(value, NUMBER).delivered_at).toBeUndefined();
  });
  it('accepts only the identity-bound official not-found code', () => {
    const value = fixture(); value.data[0].StatusCode = '3';
    expect(() => parseNovaPoshta(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    value.data[0].Number = '59000000000002';
    expect(() => parseNovaPoshta(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('rejects ambiguous identities, malformed status and API failures', () => {
    const duplicate = fixture(); duplicate.data.push(duplicate.data[0]);
    expect(() => parseNovaPoshta(duplicate, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const missing = fixture(); missing.data[0].Status = {};
    expect(() => parseNovaPoshta(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const error = fixture(); error.errors = ['Service error'];
    expect(() => parseNovaPoshta(error, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
});
describe('Nova Poshta movement parser', () => {
  it('projects only actual dated movements and keeps the carrier current point', () => {
    const result = parseNovaPoshtaHistory(history(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-03T10:00:00Z',
      last_update: '2026-01-03T10:00:00Z', weight_kg: 2.5, destination_country: 'UA', receiver_address: 'Sample Town' });
    expect(result.expected_delivery).toBeUndefined();
    expect(result.events).toHaveLength(3); expect(result.summary_only).toBeUndefined();
    expect(result.events?.map(row => row.stage)).toEqual(['delivered', 'ready_for_pickup', 'accepted']);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-SYNTHETIC|Future delivery/);
  });
  it('keeps the schedule only while the parcel is on its way', () => {
    const value = history(); value.tracking = value.tracking.slice(0, 1); value.tracking[0].event_status = 'now';
    expect(parseNovaPoshtaHistory(value, NUMBER)).toMatchObject({ status: 'in_transit', expected_delivery: '2026-01-03T12:00:00Z' });
    const waiting = history(); waiting.tracking = waiting.tracking.slice(0, 2); waiting.tracking[1].event_status = 'now';
    expect(parseNovaPoshtaHistory(waiting, NUMBER).expected_delivery).toBeUndefined();
  });
  it('drops a schedule whose day has passed on Kyiv’s clock, or whose round failed', () => {
    const value = history();
    const scan = (date: string, code: string, event_name: string) => ({ ...value.tracking[0], date, code, event: 'Departure', event_name, event_status: 'now' });
    const expected = (...rows: object[]) => parseNovaPoshtaHistory({ ...value, tracking: [value.tracking[0], ...rows] }, NUMBER).expected_delivery;
    // Scheduled for 3 January at 14:00 in Kyiv: still ahead that evening, and passed at midnight there, 22:00 UTC.
    expect(expected(scan('2026-01-03T21:30:00Z', '5', 'Left the branch'))).toBe('2026-01-03T12:00:00Z');
    expect(expected(scan('2026-01-03T22:30:00Z', '5', 'Left the branch'))).toBeUndefined();
    expect(expected(scan('2026-01-03T09:00:00Z', '101', 'The courier has left for the recipient'))).toBe('2026-01-03T12:00:00Z');
    expect(expected(scan('2026-01-03T10:00:00Z', '111', 'Unsuccessful delivery attempt'))).toBeUndefined();
    value.scheduled_delivery_date = '2026-01-04T12:00:00Z';
    expect(expected(scan('2026-01-03T10:00:00Z', '111', 'Unsuccessful delivery attempt'))).toBe('2026-01-04T12:00:00Z');
  });
  it('names the branch or locker the parcel waits at or was collected from', () => {
    const value = history();
    for (const row of value.tracking) row.division_name = 'parcel locker 2';
    expect(parseNovaPoshtaHistory(value, NUMBER).pickup_point).toBe('parcel locker 2\nSample City');
    value.tracking = value.tracking.slice(0, 2); value.tracking[1].event_status = 'now'; delete value.tracking[1].settlement_name;
    expect(parseNovaPoshtaHistory(value, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'parcel locker 2' });
    const door = history(); door.tracking[2].event = 'ReceivedDoors'; door.tracking[2].event_name = 'Delivered at the address';
    door.tracking[2].division_name = 'depot 1';
    expect(parseNovaPoshtaHistory(door, NUMBER)).toMatchObject({ status: 'delivered' });
    expect(parseNovaPoshtaHistory(door, NUMBER).pickup_point).toBeUndefined();
  });
  it('reads a return to the sending branch as returned, not delivered', () => {
    const value = history();
    value.tracking[1] = { ...value.tracking[1], code: '102', event: 'OrderCargoReturn', event_name: 'Return', division_name: 'customs terminal' };
    value.tracking[2] = { ...value.tracking[2], event: 'ShipmentReturnReceived', event_name: 'Returned', division_name: 'branch 1' };
    const result = parseNovaPoshtaHistory(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(result.events?.slice(0, 2).map(row => [row.stage, row.return_state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
    expect(result.delivered_at).toBeUndefined(); expect(result.pickup_point).toBeUndefined();
    expect(result.expected_delivery).toBeUndefined(); expect(result.destination_country).toBeUndefined();
    expect(result.receiver_address).toBeUndefined();
    // On its way back, the reply already names the sender's town and the schedule has passed.
    value.tracking.splice(2, 1); value.tracking[1].event_status = 'now';
    const open = parseNovaPoshtaHistory(value, NUMBER);
    expect(open).toMatchObject({ status: 'exception', current_stage: 'exception' });
    for (const field of ['expected_delivery', 'destination_country', 'receiver_address']) expect(open).not.toHaveProperty(field);
  });
  it('maps customs clearance in progress and a changed delivery time', () => {
    const value = history();
    value.tracking[0] = { ...value.tracking[0], code: '119', event: 'DeclarationCustomsClearanceInitiated', event_name: 'Customs clearance in progress' };
    value.tracking[1] = { ...value.tracking[1], code: '112', event: 'ChangingTheDateWithTimeInterval', event_name: 'The recipient has changed the delivery time' };
    const events = parseNovaPoshtaHistory(value, NUMBER).events!;
    expect(events[1]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map', provider_code: '112' });
    expect(events[2]).toMatchObject({ stage: 'customs', stage_source: 'carrier_map', provider_code: '119' });
    // Customs working on the papers at its terminal, by its code.
    value.tracking[0] = { ...value.tracking[0], code: '197', event: 'SyntheticEvent', event_name: 'Processing customs documents' };
    expect(parseNovaPoshtaHistory(value, NUMBER).events![2]).toMatchObject({ stage: 'customs', stage_source: 'carrier_map', provider_code: '197' });
  });
  it('reads the collection at the sender\'s door as the acceptance, under the code of the movements on the way', () => {
    const value = history();
    value.tracking[0] = { ...value.tracking[0], code: '5', event: 'SyntheticEvent', event_name: 'The courier picked up the parcel' };
    value.tracking[1] = { ...value.tracking[1], code: '5', event: 'SyntheticEvent', event_name: 'Arrived at the depot' };
    expect(parseNovaPoshtaHistory(value, NUMBER).events!.map((event) => event.stage)).toEqual(['delivered', 'in_transit', 'accepted']);
    expect(statusMap.stage('5', 'the courier picked up the parcel')).toBe('accepted');
    expect(statusMap.stage('5', 'left the depot')).toBe('in_transit');
  });
  it('reads the courier who sets out to the sender as the order still, under the round\'s code', () => {
    const value = history();
    const row = (hour: number, code: string, event_name: string) => ({ ...value.tracking[0], code, event: 'SyntheticEvent', event_name,
      event_status: 'passed', date: `2026-01-03 ${String(hour).padStart(2, '0')}:00:00` });
    const round = 'The courier has left for the recipient';
    value.tracking = [row(8, '1', 'Registered and being prepared'), row(9, '101', round), row(10, '1', 'Pickup order has been created'), row(11, '101', round)];
    expect(parseNovaPoshtaHistory(value, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered' });
    value.tracking.push(row(12, '5', 'The courier picked up the parcel'), row(13, '101', round));
    expect(parseNovaPoshtaHistory(value, NUMBER).events!.map((event) => event.stage))
      .toEqual(['out_for_delivery', 'accepted', 'registered', 'registered', 'registered', 'registered']);
  });
  it('reads one parcel\'s size, the destination country and a partner abroad', () => {
    const value = history();
    value.parcels[0] = { ...value.parcels[0], length: 40, width: 30, height: 20.5 };
    value.recipient.country_code = 'de';
    value.alternativeNumbersGWNew.push({ name: 'ClientOrder', number: 'ORDER-1' }, { name: 'UPS', number: '1z999aa10123456784' });
    expect(parseNovaPoshtaHistory(value, NUMBER)).toMatchObject({ dimensions_text: '40 × 30 × 20.5 cm', destination_country: 'DE',
      delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784' });
    // The size an import from China comes with, whatever it weighs.
    value.parcels[0] = { ...value.parcels[0], length: 11, width: 6, height: 6 };
    expect(parseNovaPoshtaHistory(value, NUMBER)).not.toHaveProperty('dimensions_text');
    value.parcels.push({ number: '59099999999980', length: 10, width: 10, height: 10 });
    value.alternativeNumbersGWNew = value.alternativeNumbersGWNew.filter((reference: { name: string }) => reference.name !== 'UPS');
    value.alternativeNumbersGWNew.push({ name: 'constructor', number: 'ABCDEFGH1234' });
    const result = parseNovaPoshtaHistory(value, NUMBER);
    expect(result.dimensions_text).toBeUndefined(); expect(result.delivery_carrier).toBeUndefined();
    value.alternativeNumbersGWNew.push({ name: 'PylonLogisticsUPS', number: '1Z999AA10123456784' });
    expect(parseNovaPoshtaHistory(value, NUMBER)).toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784' });
  });
  it('keeps the steps still planned beside the scans, and where a terminal abroad stands', () => {
    const value = history();
    const row = (date: string, event_status: string, event: string, event_name: string, code = '') => ({ ...value.tracking[0], date: `${date}.000000Z`,
      event_status, event, event_name, code });
    value.tracking = [
      { ...row('2026-01-01T08:00:00', 'passed', 'Arrival', 'Arrived at customs terminal', '5'), settlement_name: 'Sample City Abroad',
        division_coordinates: { latitude: 52.15566, longitude: 20.98474 } },
      { ...row('2026-01-02T08:00:00', 'now', 'Departure', 'Left the depot', '5'), division_coordinates: { latitude: null, longitude: null } },
      row('2026-01-02T07:00:00', 'future', 'OnTheWayDepartureFuture', 'Will leave from the sorting center'),
      row('2026-01-02T18:00:00', 'future', 'OnTheWayArrivalFuture', 'Will arrive at the sorting center'),
      row('2026-01-03T09:00:00', 'future', 'InCityRecipientPlanFuture', 'Will arrive at parcel locker 7'),
    ];
    const result = parseNovaPoshtaHistory(value, NUMBER);
    expect(result.events!.map(event => event.point)).toEqual([undefined, { latitude: 52.1557, longitude: 20.9847 }]);
    expect(result).toMatchObject({ current_stage: 'in_transit', planned_events: [
      { time: '2026-01-02T18:00:00Z', description: 'Will arrive at the sorting center', location: 'Sample City' },
      { time: '2026-01-03T09:00:00Z', description: 'Will arrive at parcel locker 7', location: 'Sample City' },
    ] });
    // Nothing is still to come once the parcel is collected.
    expect(parseNovaPoshtaHistory(history(), NUMBER)).not.toHaveProperty('planned_events');
  });
  it('places an import\'s scan without a town or a terminal in the country it names', () => {
    const value = history();
    const row = (hour: string, country_code: unknown, more: object = {}) => ({ ...value.tracking[0], date: `2026-01-01T${hour}:00:00.000000Z`, settlement_name: null,
      event: 'FlightArrived', event_name: 'Arrived at the airport', code: '81', country_code, division_coordinates: { latitude: null, longitude: null }, ...more });
    value.tracking = [row('08', 'HU'), row('09', 'UA', { division_coordinates: { latitude: 52.15566, longitude: 20.98474 } }),
      row('10', null), row('11', 'HU', { settlement_name: 'Sample City' }), row('12', 'QQ')];
    expect(parseNovaPoshtaHistory(value, NUMBER).events!.map(event => event.location)).toEqual([undefined, 'Sample City', undefined, undefined, 'Hungary']);
  });
  it('binds rerouted movements only to returned delivery references', () => {
    const value = history(); value.alternativeNumbersGWNew.push({ name: 'NPU_Redirecting', number: '59000000000002' });
    value.tracking[2].parcel_number = '59000000000002'; value.tracking[2].number = '59000000000002';
    expect(parseNovaPoshtaHistory(value, NUMBER).status).toBe('delivered');
    value.alternativeNumbersGWNew[1].name = 'LightReturnNumber';
    expect(() => parseNovaPoshtaHistory(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    value.alternativeNumbersGWNew[1].name = 'UnknownReference';
    expect(() => parseNovaPoshtaHistory(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    value.alternativeNumbersGWNew.pop();
    expect(() => parseNovaPoshtaHistory(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('follows a parcel nobody collected back to its sender under its return waybill', () => {
    const BACK = '59000000000003';
    const value = history(); value.alternativeNumbersGWNew.push({ name: 'NPU_Return', number: BACK });
    const [accepted, waiting] = value.tracking;
    waiting.event_status = 'passed';
    const row = (day: number, code: string, event: string, event_name: string, parcel_number = BACK) => ({ ...waiting, code, event, event_name,
      parcel_number, number: parcel_number, date: `2026-01-0${day}T10:00:00.000000Z` });
    value.tracking = [accepted, waiting, row(4, '102', 'OrderCargoReturn', 'Return', NUMBER), row(5, '5', 'Departure', 'Left the branch'),
      row(6, '7', 'ArrivalRecipientWarehouse', 'Arrived at the branch'), { ...row(7, '9', 'ReceivedDoors', 'Delivered at the address'), event_status: 'now' }];
    const result = parseNovaPoshtaHistory(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender', last_update: '2026-01-07T10:00:00Z' });
    for (const field of ['delivered_at', 'pickup_point', 'expected_delivery', 'receiver_address']) expect(result).not.toHaveProperty(field);
    expect(result.events!.map((event) => [event.stage, event.provider_leg, event.original_description])).toEqual([
      ['returned', 'return', 'Delivered at the address'], ['exception', 'return', undefined], ['exception', 'return', undefined],
      ['exception', undefined, undefined], ['ready_for_pickup', undefined, undefined], ['accepted', undefined, undefined]]);
  });
  it('allows administrative references when the actual parcel identity is bound', () => {
    const value = history(); value.tracking[1].number = '104-SYNTHETIC'; value.tracking[1].code = '104';
    value.tracking[1].event = 'OrderRedirecting'; value.tracking[1].event_name = 'Delivery location has been changed';
    expect(parseNovaPoshtaHistory(value, NUMBER).events?.[1]?.stage).toBe('in_transit');
  });
  it('retains malformed clock uncertainty and unmapped new codes', () => {
    const value = history(); value.tracking[2].date = '2026-02-30T10:00:00Z'; value.tracking[2].code = 'NEW';
    const result = parseNovaPoshtaHistory(value, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_update: null });
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '2026-02-30T10:00:00Z' });
    expect(result.current_stage).toBeUndefined(); expect(result.delivered_at).toBeUndefined();
  });
  it('keeps empty and future-only paths inconclusive', () => {
    const value = history(); value.tracking = value.tracking.filter((row: { event_status: string }) => row.event_status === 'future');
    expect(() => parseNovaPoshtaHistory(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    value.tracking = [];
    expect(() => parseNovaPoshtaHistory(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it.each(['+99:00', '+02:99', '+14:01'])('keeps impossible offset %s unresolved', offset => {
    const value = history(); value.tracking[2].date = `2026-01-03T10:00:00${offset}`;
    value.scheduled_delivery_date = value.tracking[2].date;
    const result = parseNovaPoshtaHistory(value, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.expected_delivery).toBeUndefined(); expect(result.events?.[0]?.time).toBeUndefined();
  });
  it('keeps the stated instant of a scan abroad', () => {
    const value = history();
    const row = value.tracking[0];
    value.tracking = [
      { ...row, date: '2026-12-01T11:43:17.000000Z', settlement_name: 'Warsaw' },
      { ...row, date: '2026-12-02T05:10:00.000000Z', settlement_name: 'New York' },
      { ...row, date: '2026-12-03T08:00:00.000000Z', settlement_name: 'Kyiv' },
    ];
    const events = parseNovaPoshtaHistory(value, NUMBER).events!;
    expect(events.map(({ time }) => time)).toEqual(['2026-12-03T08:00:00Z', '2026-12-02T05:10:00Z', '2026-12-01T11:43:17Z']);
    expect(events.every((event) => event.local_time === undefined && event.time_zone === undefined)).toBe(true);
  });
  it('rejects wrong identities and malformed, oversized or ambiguous movements', () => {
    const wrong = history(); wrong.number = '59000000000002';
    expect(() => parseNovaPoshtaHistory(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const missing = history(); delete missing.tracking[0].parcel_number;
    expect(() => parseNovaPoshtaHistory(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const state = history(); state.tracking[0].event_status = 'NEW';
    expect(() => parseNovaPoshtaHistory(state, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const ambiguous = history(); ambiguous.tracking[1].event_status = 'now';
    expect(() => parseNovaPoshtaHistory(ambiguous, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const huge = history(); huge.tracking = Array.from({ length: 1001 }, () => huge.tracking[0]);
    expect(() => parseNovaPoshtaHistory(huge, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});
describe('Nova Poshta retrieval', () => {
  it('requests anonymous movement history from the current public site', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(history())));
    await new NovaPoshtaTracker({ fetcher }).fetch(NUMBER);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`https://api.novapost.com/site/v.1.0/shipments/tracking/${NUMBER}`);
    expect(new Headers(init?.headers).get('Accept-Language')).toBe('en');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.body).toBeUndefined(); expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('falls back to anonymous status after an inconclusive history reply', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({ errors: { errorMessage: 'shipment_received' } }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(fixture())));
    const result = await new NovaPoshtaTracker({ fetcher }).fetch(NUMBER);
    expect(result.summary_only).toBe(true); expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe('https://api.novaposhta.ua/v2.0/json/');
    expect(JSON.parse(init!.body as string)).toEqual({ modelName: 'TrackingDocument', calledMethod: 'getStatusDocuments',
      methodProperties: { Documents: [{ DocumentNumber: NUMBER, Phone: '' }], Language: 'EN' }, system: 'Tracking' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
  it('adds the street of the branch or locker the parcel waits at, from the status API', async () => {
    const value = history(); value.tracking = value.tracking.slice(0, 2);
    Object.assign(value.tracking[1], { event_status: 'now', division_name: 'parcel locker 28841' });
    const status = fixture(); status.data[0].StatusCode = '7';
    status.data[0].WarehouseRecipientAddress = 'с. Зразкове, Поштомат "Нова Пошта" №28841: вул. Прикладна, 2 (маг. "Зразок")';
    const answers = (second: Response | Error) => vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(value)))
      .mockImplementationOnce(async () => { if (second instanceof Error) throw second; return second; });
    const fetcher = answers(new Response(JSON.stringify(status)));
    const result = await new NovaPoshtaTracker({ fetcher }).fetch(NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'parcel locker 28841\nвул. Прикладна, 2 (маг. "Зразок")\nSample City' });
    expect(result.summary_only).toBeUndefined(); expect(JSON.stringify(result)).not.toContain('PRIVATE-SYNTHETIC');
    expect(JSON.parse(fetcher.mock.calls[1]![1]!.body as string).methodProperties.Documents).toEqual([{ DocumentNumber: NUMBER, Phone: '' }]);
    // The history stands without it.
    for (const second of [new Error('offline'), new Response('busy', { status: 503 }), new Response('{"success":false,"data":[],"errors":["Service error"]}')]) {
      await expect(new NovaPoshtaTracker({ fetcher: answers(second) }).fetch(NUMBER)).resolves.toMatchObject({ pickup_point: 'parcel locker 28841\nSample City' });
    }
    // Redirected under another waybill, it may wait in another town at a branch of the same number.
    value.alternativeNumbersGWNew.push({ name: 'NPU_Redirecting', number: '59000000000002' });
    const redirected = answers(new Response(JSON.stringify(status)));
    await expect(new NovaPoshtaTracker({ fetcher: redirected }).fetch(NUMBER)).resolves.toMatchObject({ pickup_point: 'parcel locker 28841\nSample City' });
    expect(redirected).toHaveBeenCalledTimes(1);
    const recognized = answers(new Error('not asked'));
    await expect(adapter({ fetcher: recognized, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).recognize!(NUMBER))
      .resolves.toMatchObject({ known: true });
    expect(recognized).toHaveBeenCalledTimes(1);
  });
  describe('the hours of the point a parcel waits at', () => {
    const TOWN = '00000000-0000-11e4-ab6d-000000000001';
    const at = (event_status = 'now', extra: object = {}) => {
      const value = history(); value.tracking = value.tracking.slice(0, 2);
      Object.assign(value.tracking[1], { event_status, division_name: 'branch 2', settlement_external_id: TOWN, ...extra });
      return value;
    };
    const Schedule = { Monday: '08:00-20:00', Tuesday: '00:01-23:59', Wednesday: '20:00-08:00', Thursday: '11:00-16:00', Friday: '-', Saturday: '', Sunday: '-' };
    const listed = (extra: object = {}) => ({ success: true, data: [{ Number: '2', SettlementRef: TOWN, CategoryOfWarehouse: 'Branch', WarehouseStatus: 'Working', Schedule, ...extra }] });
    const service = (value: unknown, directory: () => Response) => {
      const asked: Record<string, unknown>[] = [];
      const fetcher = vi.fn<typeof fetch>(async (_, init) => {
        const body = init?.body ? JSON.parse(init.body as string) as Record<string, unknown> : null;
        if (!body) return Response.json(value);
        if (body.calledMethod !== 'getWarehouses') return Response.json(fixture());
        asked.push(body.methodProperties as Record<string, unknown>);
        return directory();
      });
      return { asked, tracker: new NovaPoshtaTracker({ fetcher }) };
    };
    it('come from the directory, once for the parcels waiting there', async () => {
      const { asked, tracker } = service(at(), () => Response.json(listed()));
      for (let check = 0; check < 2; check++) {
        expect((await tracker.fetch(NUMBER)).pickup_hours).toMatchObject({ time_zone: 'Europe/Kyiv',
          week: [[['08:00', '20:00']], [['00:00', '24:00']], null, [['11:00', '16:00']], [], null, []] });
      }
      expect(asked).toEqual([{ SettlementRef: TOWN, WarehouseId: '2', Limit: '5', Page: '1' }]);
    });
    it('are not asked before the parcel waits, once it was collected, or without the town', async () => {
      const collected = history(); Object.assign(collected.tracking[2], { division_name: 'branch 2', settlement_external_id: TOWN });
      const moving = history(); moving.tracking = moving.tracking.slice(0, 1); Object.assign(moving.tracking[0], { event_status: 'now', division_name: 'branch 1', settlement_external_id: TOWN });
      for (const value of [collected, moving, at('now', { settlement_external_id: '' })]) {
        const { asked, tracker } = service(value, () => Response.json(listed()));
        expect(await tracker.fetch(NUMBER)).not.toHaveProperty('pickup_hours');
        expect(asked).toEqual([]);
      }
    });
    it('leave the history as it is when the directory fails or lists another point', async () => {
      for (const directory of [() => new Response('busy', { status: 503 }), () => Response.json({ success: false, data: [], errors: ['Service error'] }), () => Response.json(listed({ Number: '20' })),
        () => { throw new TypeError('synthetic failure'); }]) {
        const result = await service(at(), directory).tracker.fetch(NUMBER);
        expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'branch 2\nSample City' });
        expect(result).not.toHaveProperty('pickup_hours');
      }
    });
    it('are those of the very point', () => {
      const key = { settlement: TOWN, number: '2', category: 'Branch' };
      expect(novaPoshtaPoint(at(), 'branch 2')).toEqual(key);
      expect(novaPoshtaPoint(at('now', { division_name: 'pickup point 2' }), 'pickup point 2')?.category).toBe('Store');
      expect(novaPoshtaPoint(at('now', { division_name: 'depot 2' }), 'depot 2')).toBeNull();
      // Two towns with a branch of the number leave it open.
      const two = at(); Object.assign(two.tracking[0], { division_name: 'branch 2', settlement_external_id: TOWN.replace(/1$/, '2') });
      expect(novaPoshtaPoint(two, 'branch 2')).toBeNull();
      const closed = Object.fromEntries(Object.keys(Schedule).map(day => [day, '-']));
      expect(novaPoshtaPointHours(listed(), key)).not.toBeNull();
      for (const extra of [{ CategoryOfWarehouse: 'Postomat' }, { WarehouseStatus: 'NotWorking' }, { Schedule: closed }, { Schedule: null }]) expect(novaPoshtaPointHours(listed(extra), key)).toBeNull();
    });
  });
  it('takes the street of the same branch and the same waybill only', () => {
    const value = fixture(); const street = (point: string, number = NUMBER) => novaPoshtaBranchStreet(value, number, point);
    value.data[0].WarehouseRecipientAddress = 'м. Зразок, Відділення №9 (до 30 кг на одне місце): вул. Прикладна, 9а';
    expect(street('branch 9\nSample City')).toBe('вул. Прикладна, 9а');
    expect(street('branch 99\nSample City')).toBe(''); expect(street('customs terminal\nSample City')).toBe('');
    expect(street('branch 9\nSample City', '59000000000002')).toBe('');
    value.data[0].WarehouseRecipientAddress = '';
    expect(street('branch 9\nSample City')).toBe('');
  });
  it('accepts only the official JSON absence response and never hides a wrong identity', async () => {
    const absent = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ errors: { errorMessage: 'not_found' } }), { status: 404 }));
    await expect(new NovaPoshtaTracker({ fetcher: absent }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(absent).toHaveBeenCalledTimes(1);
    const wrong = history(); wrong.number = '59000000000002';
    const mixed = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(wrong)));
    await expect(new NovaPoshtaTracker({ fetcher: mixed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    expect(mixed).toHaveBeenCalledTimes(1);
  });
  it('recognizes a waybill with movements and the official absence, and asks nothing for a number it does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(history())))
      .mockResolvedValueOnce(new Response(JSON.stringify({ errors: { errorMessage: 'not_found' } }), { status: 404 }));
    const carrier = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(carrier.recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(carrier.recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(carrier.recognize!('NP00000000000001')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  // Synthetic numbers in the layouts novapost.com's tracker routes to the same movement feed; none is a real parcel.
  const INTERNATIONAL = 'SHPL0000000001';
  const international = () => JSON.parse(JSON.stringify(history()).replaceAll(NUMBER, INTERNATIONAL));
  it('reads a Nova Post international number from the movement feed alone', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(international())));
    await expect(new NovaPoshtaTracker({ fetcher }).fetch(' shpl 0000000001 ')).resolves.toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(fetcher.mock.calls[0]![0]).toBe(`https://api.novapost.com/site/v.1.0/shipments/tracking/${INTERNATIONAL}`);
    for (const number of ['SHUA0000000001', 'TNUA0000000001', 'RSSHUA0000000001']) {
      await expect(new NovaPoshtaTracker({ fetcher }).fetch(number), number).rejects.toMatchObject({ kind: 'schema' });
    }
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('reads novapost.com links to the numbers it takes', () => {
    for (const [link, number] of [[`https://novapost.com/en-pl/tracking/${INTERNATIONAL}`, INTERNATIONAL],
      [`https://www.novapost.com/de-de/tracking/${NUMBER}/`, NUMBER]]) {
      expect(parseTrackingInput(link!), link).toMatchObject({ trackingNumber: number, carrier: 'nova-poshta' });
    }
    expect(parseTrackingInput('https://novapost.com/en-pl/tracking/NP00000000000001').carrier).not.toBe('nova-poshta');
  });
  it('never asks the older status API about an international number, which it reads as unknown', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({ errors: { errorMessage: 'shipment_received' } }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ errors: { errorMessage: 'not_found' } }), { status: 404 }));
    await expect(new NovaPoshtaTracker({ fetcher }).fetch(INTERNATIONAL)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(new NovaPoshtaTracker({ fetcher }).fetch(INTERNATIONAL)).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(`https://api.novapost.com/site/v.1.0/shipments/tracking/${INTERNATIONAL}`));
    const unknown = fixture(); unknown.data[0].Number = INTERNATIONAL; unknown.data[0].StatusCode = '3';
    expect(() => parseNovaPoshta(unknown, INTERNATIONAL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('rejects cross-border input and cancellation before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['NP00000000000001', 'SHUA000000001', 'SH1A0000000001', 'XSHUA0000000001']) {
      await expect(new NovaPoshtaTracker({ fetcher }).fetch(number), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(new NovaPoshtaTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
