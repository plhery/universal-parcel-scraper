import { describe, expect, it } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { askedOnlyWhenNamed, outsideCountryLast } from '../../core/testing/recognition.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { STAGES } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import delivered from './fixtures/delivered.json' with { type: 'json' };
import fixture from './fixtures/service-point.en.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { DhlEcommerceEsTracker, adapter } from './adapter.js';
import { normalizeDhlEcommerceEsNumber, parseDhlEcommerceEs } from './parser.js';
import { dhlEcommerceEsStatus, dhlEcommerceEsSummaryStage, statusMap } from './status.js';

const NUMBER = '2899999980';
const INBOUND = 'CC000000005DE';
const POINT = 'EXAMPLE NEWSAGENT\nCALLE DE EJEMPLO 1\n00000 EXAMPLEVILLE';
const REJECTED = '<html><head><title>Request Rejected</title></head><body>The requested URL was rejected. Please consult with your administrator.</body></html>';
const clone = () => structuredClone(fixture);
const environment = (fetcher: typeof fetch) => ({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {}, fetcher });
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

describe('DHL eCommerce Iberia parser', () => {
  it('reads a parcel collected at a ServicePoint, newest scan first, on local clocks', () => {
    const result = normalizeCarrierResult(parseDhlEcommerceEs(clone(), NUMBER));
    expect(result.status).toBe('delivered');
    expect(result.current_stage).toBe('delivered');
    expect(result.last_status_text).toBe('Parcel picked up by recipient');
    expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBe('2026-03-12T10:15:00');
    expect(result.delivered_at).toBeUndefined();
    expect(result.events).toHaveLength(10);
    expect(result.events?.[0]).toEqual({ provider_code: 'RS', description: 'Parcel picked up by recipient', location: 'Madrid',
      local_time: '2026-03-12T10:15:00', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events?.[7]).toMatchObject({ provider_code: 'ZZZ', description: 'Arrived at Madrid', location: 'Madrid' });
    expect(result.events?.at(-1)).toEqual({ provider_code: 'DOC', description: 'Shipment data received',
      local_time: '2026-03-10T19:45:00', stage: 'registered', stage_source: 'carrier_map' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'in_transit', 'in_transit', 'in_transit',
      'failed_attempt', 'out_for_delivery', 'in_transit', 'in_transit', 'registered']);
    expect(result.events?.every((event) => event.time === undefined)).toBe(true);
  });

  it('keeps the ServicePoint a parcel was collected from, the weight and none of the sender\'s references', () => {
    const result = parseDhlEcommerceEs(clone(), NUMBER);
    expect(result.pickup_point).toBe(POINT);
    const output = JSON.stringify(result);
    for (const dropped of ['ES-0000000', 'Servicepoint"', '09:00 - 14:00', 'REF-0000001', '1000001', '28 6099999980']) {
      expect(output).not.toContain(dropped);
    }
    expect(Object.keys(result).sort()).toEqual(['current_stage', 'current_stage_source', 'destination_country', 'events', 'expected_delivery',
      'last_status_text', 'last_update', 'last_update_local', 'pickup_point', 'piece_numbers', 'service_name', 'shipment_number', 'status', 'weight_kg']);
    expect(result).toMatchObject({ weight_kg: 2, service_name: 'DHL PARCEL IBERIA', destination_country: 'ES' });
  });

  it('gives the expected day of a parcel on its way, and none once it waits, is delivered or goes back', () => {
    const moving = { ...clone(), Status: 4, DeliveryDate: '2026-03-12T00:00:00Z' as unknown };
    moving.Tracking = moving.Tracking.slice(6);
    expect(normalizeCarrierResult(parseDhlEcommerceEs(moving, NUMBER))).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-12' });
    for (const DeliveryDate of ['0001-01-01T00:00:00', '2026-02-30T00:00:00Z', '12/03/2026', '', null]) {
      expect(parseDhlEcommerceEs({ ...moving, DeliveryDate }, NUMBER).expected_delivery, String(DeliveryDate)).toBeNull();
    }
    for (const Status of [5, 7, 8]) expect(parseDhlEcommerceEs({ ...moving, Status }, NUMBER).expected_delivery, String(Status)).toBeNull();
    const waiting = { ...clone(), Status: 4 };
    waiting.Tracking = waiting.Tracking.slice(1);
    expect(parseDhlEcommerceEs(waiting, NUMBER).expected_delivery).toBeNull();
    expect(parseDhlEcommerceEs(clone(), NUMBER).expected_delivery).toBeNull();
  });

  it('gives the last day to collect a waiting parcel, the one before the day the page names', () => {
    const waiting = { ...clone(), Status: 5, PickupDate: '01/04/2026 0:00:00' as unknown };
    waiting.Tracking = waiting.Tracking.slice(1);
    expect(normalizeCarrierResult(parseDhlEcommerceEs(waiting, NUMBER)).pickup_deadline).toBe('2026-03-31');
    for (const PickupDate of ['01/01/0001 0:00:00', '2026-04-01', '31/02/2026', null, undefined]) {
      expect(parseDhlEcommerceEs({ ...waiting, PickupDate }, NUMBER), String(PickupDate)).not.toHaveProperty('pickup_deadline');
    }
    expect(parseDhlEcommerceEs({ ...clone(), PickupDate: '01/04/2026 0:00:00' }, NUMBER)).not.toHaveProperty('pickup_deadline');
  });

  it("reads the ServicePoint's week while the parcel waits there", () => {
    const readAt = new Date('2026-03-11T13:00:00Z');
    const hours = (point: object, more: object = {}) => normalizeCarrierResult(parseDhlEcommerceEs({ ...clone(), Status: 5,
      Tracking: clone().Tracking.slice(1), ...more, ServicePoint: { ...clone().ServicePoint, ...point } }, NUMBER, readAt)).pickup_hours;
    const week = [[['09:00', '14:00'], ['17:00', '20:00']], null, null, null, null, null, []];
    expect(hours({})).toEqual({ time_zone: 'Europe/Madrid', read_at: '2026-03-11T13:00:00Z', week });
    // The Canary Islands keep another clock, and the point's own code names its country beside a depot that doesn't.
    expect(hours({ ZipCode: '35001' })).toMatchObject({ time_zone: 'Atlantic/Canary' });
    expect(hours({ Code: 'PT-0000000', ZipCode: '9500-000' }, { DestinationCode: 'XX' })).toMatchObject({ time_zone: 'Atlantic/Azores' });
    for (const Schedules of [undefined, null, 'Monday', [], [null], [{ DayOfWeek: 7 }], [{ DayOfWeek: 1, TimeRange: 9 }], [{ DayOfWeek: 1, TimeRange: 'mornings' }]]) {
      expect(hours({ Schedules }), JSON.stringify(Schedules)).toBeUndefined();
    }
    expect(normalizeCarrierResult(parseDhlEcommerceEs(clone(), NUMBER, readAt))).not.toHaveProperty('pickup_hours');
  });

  it("names the shipment by the number its page shows, whichever was asked, and a single parcel's barcode", () => {
    const plate = 'JJD00000000000000000001';
    const own = { shipment_number: NUMBER, piece_numbers: [plate] };
    expect(normalizeCarrierResult(parseDhlEcommerceEs(clone(), NUMBER))).toMatchObject(own);
    expect(parseDhlEcommerceEs({ ...clone(), ExpeditionNumber: plate }, plate)).toMatchObject(own);
    expect(parseDhlEcommerceEs(structuredClone(delivered), INBOUND)).toMatchObject({ shipment_number: 'DE00000050', piece_numbers: [INBOUND] });
    // Of several parcels only one is named; and a barcode that is not the asked one is another parcel's.
    expect(parseDhlEcommerceEs({ ...clone(), ItemsNumber: '3' }, NUMBER)).not.toHaveProperty('piece_numbers');
    const other = 'JJD00000000000000000002';
    expect(parseDhlEcommerceEs({ ...clone(), ExpeditionNumber: other }, other)).not.toHaveProperty('piece_numbers');
    for (const TLGNumber of ['28 6000000007', '28', null]) {
      expect(parseDhlEcommerceEs({ ...clone(), TLGNumber }, NUMBER), String(TLGNumber)).not.toHaveProperty('shipment_number');
    }
  });

  it("reads the country from the delivering depot's code", () => {
    for (const [DestinationCode, country] of [['01', 'ES'], ['52', 'ES'], ['71', 'PT'], ['74', 'PT'], ['53', undefined], ['DE', undefined], [28, undefined]] as const) {
      expect(parseDhlEcommerceEs({ ...clone(), DestinationCode }, NUMBER).destination_country, String(DestinationCode)).toBe(country);
    }
  });

  it('gives the ServicePoint its address while the parcel waits there', () => {
    const waiting = clone();
    waiting.Tracking = waiting.Tracking.slice(1);
    waiting.DeliveredInServicePoint = false;
    const result = normalizeCarrierResult(parseDhlEcommerceEs(waiting, NUMBER));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: POINT });
    // Without its street or town the ServicePoint is its name alone.
    for (const field of ['Address', 'Location'] as const) {
      const partial = structuredClone(waiting);
      partial.ServicePoint[field] = ' ';
      expect(parseDhlEcommerceEs(partial, NUMBER).pickup_point).toBe('EXAMPLE NEWSAGENT');
    }
    const unzipped = structuredClone(waiting);
    unzipped.ServicePoint.ZipCode = '';
    expect(parseDhlEcommerceEs(unzipped, NUMBER).pickup_point).toBe('EXAMPLE NEWSAGENT\nCALLE DE EJEMPLO 1\nEXAMPLEVILLE');
    waiting.ServicePoint.Name = '   ';
    expect(parseDhlEcommerceEs(waiting, NUMBER).pickup_point).toBeUndefined();
  });

  it('names no ServicePoint before the parcel reaches it or after a delivery elsewhere', () => {
    const planned = clone();
    planned.Tracking = planned.Tracking.slice(3);
    expect(parseDhlEcommerceEs(planned, NUMBER).current_stage).toBe('in_transit');
    expect(parseDhlEcommerceEs(planned, NUMBER).pickup_point).toBeUndefined();
    // Collection needs the recipient's pickup scan and the shipment's word that it was delivered there.
    const unflagged = clone();
    unflagged.DeliveredInServicePoint = false;
    expect(parseDhlEcommerceEs(unflagged, NUMBER).pickup_point).toBeUndefined();
    expect(parseDhlEcommerceEs({ ...clone(), DeliveredInServicePoint: undefined }, NUMBER).pickup_point).toBeUndefined();
    const door = clone();
    door.Tracking[0] = { ...door.Tracking[0]!, Code: 'R', SolutionCode: 'REP', Description: 'Delivered' };
    expect(parseDhlEcommerceEs(door, NUMBER)).toMatchObject({ current_stage: 'delivered' });
    expect(parseDhlEcommerceEs(door, NUMBER).pickup_point).toBeUndefined();
    const doorstep = { ...structuredClone(delivered), DeliveredInServicePoint: true, ServicePoint: clone().ServicePoint };
    expect(parseDhlEcommerceEs(doorstep, INBOUND).pickup_point).toBeUndefined();
  });

  it('reads the weight in kilos and nothing else', () => {
    const payload = clone();
    for (const [weight, expected] of [['2,5', 2.5], [' 12 ', 12], [3, 3], ['0', undefined], ['', undefined], ['2 kg', undefined],
      ['-1', undefined], ['150000', undefined], [null, undefined]] as const) {
      (payload as { Weight: unknown }).Weight = weight;
      expect(parseDhlEcommerceEs(payload, NUMBER).weight_kg).toBe(expected);
    }
  });

  it('reads a door delivery with a depot scan that lost its code', () => {
    const result = parseDhlEcommerceEs(structuredClone(delivered), INBOUND.toLowerCase());
    expect(result.status).toBe('delivered');
    expect(result.last_status_text).toBe('Entregado');
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit',
      'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'registered']);
    expect(result.events?.[2]).toEqual({ description: 'Tránsito en Valencia', location: 'Valencia', local_time: '2026-03-17T07:35:00',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result.events?.at(-1)?.location).toBeUndefined();
    // CTT Express delivers it in Spain under its own label code.
    expect(result).toMatchObject({ weight_kg: 2, delivery_carrier: 'ctt-express', delivery_tracking_number: '0099990099990000000001' });
    for (const code of ['00999900999900000000', 'REF-0000002', 42]) {
      expect(parseDhlEcommerceEs({ ...structuredClone(delivered), ShippingCode: code }, INBOUND).delivery_carrier).toBeUndefined();
    }
    const asked = { ...structuredClone(delivered), ExpeditionNumber: '0099990099990000000001' };
    expect(parseDhlEcommerceEs(asked, '0099990099990000000001').delivery_tracking_number).toBeUndefined();
  });

  it('files arrangements, incidents and returns, and reopens a delivery a later round contradicts', () => {
    const scan = (Code: string, Description: string, Time: string, SolutionCode?: string) =>
      ({ Date: '20/03/2026', Time, Description, Code, ...(SolutionCode ? { SolutionCode } : {}), Town: 'Valencia' });
    const payload = clone();
    payload.Status = 0;
    payload.Tracking = [scan('EC', 'Delivery agreed with recipient 23/03/2026', '18:00'), scan('CR', 'Receiver closed: delivery not possible', '12:00', 'CLI'),
      scan('PC', 'Delivered, POD pending', '11:00', 'DHL'), scan('CH', 'Not delivered today: delivery expected for the next working day', '10:00', 'RET')];
    const reopened = parseDhlEcommerceEs(payload, NUMBER);
    expect(reopened).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivery agreed with recipient 23/03/2026' });
    expect(reopened.events?.map((event) => event.stage)).toEqual(['in_transit', 'failed_attempt', 'delivered', 'failed_attempt']);
    payload.Tracking = payload.Tracking.slice(2);
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // Wrong address details stop the parcel until someone corrects them: an incidence, not a missed recipient.
    payload.Tracking = [scan('DI', 'Incorrect address details: delivery not possible', '09:00'), scan('A', 'Out for delivery', '07:00')];
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    payload.Tracking = [scan('RT', 'Shipment being returned to sender', '09:00', 'DEV'), scan('FA', 'Shipment with incidence', '08:00', 'DHL')];
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Shipment being returned to sender' });
    payload.Tracking = [scan('ZZZ', 'Picked up', '08:00'), scan('BS', 'Parcel dropped off at DHL ServicePoint', '07:00')];
    const accepted = parseDhlEcommerceEs(payload, NUMBER);
    expect(accepted).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'Picked up Valencia' });
    expect(accepted.events?.map((event) => event.stage)).toEqual(['accepted', 'accepted']);
    // The delivering depot's receipt comes without a code and without its town in the wording.
    payload.Tracking = [{ Date: '20/03/2026', Time: '08:50', Description: 'Shipment received at DHL Depot', Town: 'Valencia' } as typeof payload.Tracking[number]];
    expect(parseDhlEcommerceEs(payload, NUMBER).events?.[0]).toMatchObject({ description: 'Shipment received at DHL Depot', stage: 'in_transit' });
    expect(parseDhlEcommerceEs(payload, NUMBER).events?.[0]?.provider_code).toBeUndefined();
    // The handover to CTT Express comes without a code, with a link to CTT Express's tracker.
    const handover = 'Your shipment will be delivered by our logistics partner CTT. You can check the delivery status here:';
    payload.Tracking = [{ Date: '20/03/2026', Time: '09:10', Description: handover, Town: '', TrackingUrl: 'https://www.cttexpress.com/localizador-de-envios/?sc=0099990099990000000001', DataType: 'EV' } as unknown as typeof payload.Tracking[number]];
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ current_stage: 'in_transit', events: [{ description: handover, stage: 'in_transit' }] });
    expect(statusMap.stage(null, normalizeStatusWording(handover))).toBe('in_transit');
  });

  it('takes the stage of an unknown code from the shipment status', () => {
    const payload = clone();
    payload.Tracking = payload.Tracking.slice(1);
    payload.Tracking[0]!.Code = 'QQ';
    payload.Status = 5;
    const result = parseDhlEcommerceEs(payload, NUMBER);
    expect(result.events?.[0]).toMatchObject({ provider_code: 'QQ', description: 'Delivered to DHL ServicePoint, ready for collection by the recipient' });
    expect(result.events?.[0]?.stage).toBeUndefined();
    expect(result.current_stage).toBe('ready_for_pickup');
    expect(result.status).toBe('in_transit');
    payload.Status = 0;
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'unknown' });
    expect(dhlEcommerceEsSummaryStage('8')).toBeUndefined();
  });

  it('follows the latest scan while the parcel is on its way and keeps a delivery under a later notice', () => {
    const payload = clone();
    payload.Tracking = payload.Tracking.slice(5);
    payload.Status = 6;
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt',
      last_update_local: '2026-03-11T12:01:00' });
    const noticed = clone();
    noticed.Tracking.unshift({ Date: '12/03/2026', Time: '11:00', Description: 'An attempt was made to contact the recipient by phone', Code: 'GT', Town: 'Madrid' });
    expect(parseDhlEcommerceEs(noticed, NUMBER)).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-03-12T11:00:00' });
  });

  it("keeps the stage of the scan before the shipment's data when the data comes after the parcel", () => {
    const payload = clone();
    const [arrival, data] = payload.Tracking.slice(-2);
    payload.Tracking = [{ ...data!, Date: '10/03/2026', Time: '20:34' }, { ...arrival!, Date: '10/03/2026', Time: '17:09' }];
    payload.Status = 1;
    const result = parseDhlEcommerceEs(payload, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update_local: '2026-03-10T20:34:00' });
    expect(result.last_status_text).toBe(result.events![1]!.description);
    expect(result.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['DOC', 'in_transit', 'none'], ['ZZZ', 'in_transit', 'carrier_map']]);
    // The data alone is the label.
    expect(parseDhlEcommerceEs({ ...payload, Tracking: [data!] }, NUMBER)).toMatchObject({ current_stage: 'registered' });
  });

  it('keeps the stage of the scan before a note on the delivery, and reads a refusal as a problem', () => {
    const payload = clone();
    const [round, arrival] = [payload.Tracking[6]!, payload.Tracking.at(-2)!];
    const note = { Date: '11/03/2026', Time: '12:00', Description: 'Additional instructions for the delivery have been updated', Code: 'OBS', Town: 'Madrid' };
    payload.Tracking = [note, { ...round, Date: '11/03/2026', Time: '09:00', Description: 'Out for delivery', Code: 'A' }, arrival];
    payload.Status = 2;
    const noted = parseDhlEcommerceEs(payload, NUMBER);
    expect(noted).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
    expect(noted.events?.[0]).toMatchObject({ provider_code: 'OBS', stage: 'out_for_delivery', stage_source: 'none' });
    payload.Tracking[0] = { ...note, Description: 'Refused because of damage If you are the sender, please contact DHL Parcel, if you are the recipient please contact the sender', Code: 'MR' };
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads the round that takes the parcel to its ServicePoint as out for delivery, after the request it fulfils', () => {
    const payload = clone();
    // The recipient asked for a ServicePoint the day before; the next round took the parcel there.
    payload.Tracking = [payload.Tracking[0]!, payload.Tracking[1]!, payload.Tracking[2]!, payload.Tracking[6]!,
      { Date: '10/03/2026', Time: '21:30', Description: 'Delivery at DHL ServicePoint requested', Code: 'SPO', Town: 'Madrid' },
      { ...payload.Tracking[3]!, Date: '10/03/2026', Time: '21:30' }, ...payload.Tracking.slice(7)];
    const result = parseDhlEcommerceEs(payload, NUMBER);
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['RS', 'delivered'], ['IS', 'ready_for_pickup'],
      ['ES', 'out_for_delivery'], ['A', 'out_for_delivery'], ['AS', 'in_transit'], ['SPO', 'in_transit'], ['ZZZ', 'in_transit'],
      ['ZZZ', 'in_transit'], ['DOC', 'registered']]);
    // After a failed round, the way to the ServicePoint is transit.
    expect(parseDhlEcommerceEs(clone(), NUMBER).events?.find((event) => event.provider_code === 'ES')?.stage).toBe('in_transit');
  });

  it('keeps a parcel waiting at its ServicePoint when the way there is written after the arrival', () => {
    const payload = clone();
    const [, arrival, way] = payload.Tracking;
    payload.Tracking = [{ ...way!, Date: arrival!.Date, Time: '23:10' }, ...payload.Tracking.filter((row) => row !== way).slice(1)];
    const result = parseDhlEcommerceEs(payload, NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: POINT, last_status_text: arrival!.Description });
    expect(result.events?.[0]).toMatchObject({ provider_code: 'ES', stage: 'ready_for_pickup', stage_source: 'none' });
  });

  it('waits at the ServicePoint after a "Delivered" written minutes before the arrival there', () => {
    const payload = clone();
    const arrival = payload.Tracking[1]!;
    payload.Tracking = [arrival, { ...payload.Tracking[2]!, Code: 'R', SolutionCode: 'REP', Description: 'Delivered' }, ...payload.Tracking.slice(5)];
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: POINT,
      last_status_text: arrival.Description });
  });

  it('reads the scans after the start of a return as the way back, whose delivery is the sender\'s', () => {
    const scan = (Code: string, Description: string, Town: string, Time: string) => ({ Date: '20/03/2026', Time, Description, Code, Town });
    const payload = clone();
    const back = [scan('ZZZ', 'Departed from', 'Barcelona', '18:00'), scan('RT', 'Shipment being returned to sender', 'Valencia', '12:00'),
      scan('ZZZ', 'Arrived at', 'Valencia', '09:00')];
    payload.Tracking = back;
    const moving = parseDhlEcommerceEs(payload, NUMBER);
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Departed from Barcelona' });
    expect(moving.events?.map((event) => [event.stage, event.return_state])).toEqual([['exception', 'under_way'], ['exception', undefined], ['in_transit', undefined]]);
    payload.Tracking = [scan('R', 'Delivered', 'Barcelona', '20:00'), ...back];
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ current_stage: 'returned' });
    // A round where the return was announced brings the parcel to its recipient after all.
    payload.Tracking = [scan('A', 'Out for delivery', 'Valencia', '18:00'), ...back.slice(1)];
    expect(parseDhlEcommerceEs(payload, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('leaves a malformed clock out and never guesses one', () => {
    const payload = clone();
    payload.Tracking[0]!.Date = '31/02/2026';
    payload.Tracking[1]!.Time = '24:00';
    const result = parseDhlEcommerceEs(payload, NUMBER);
    expect(result.events?.[0]?.local_time).toBeUndefined();
    expect(result.events?.[1]?.local_time).toBeUndefined();
    expect(result.last_update_local).toBeUndefined();
  });

  it('requires the answer to echo the requested number', () => {
    const wrong = clone();
    wrong.ExpeditionNumber = '2800000008';
    expect(() => parseDhlEcommerceEs(wrong, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // The licence plate of another query is not this shipment's identity.
    expect(() => parseDhlEcommerceEs(clone(), 'JJD00000000000000000001')).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const spaced = clone();
    spaced.ExpeditionNumber = '28 99999980';
    expect(() => parseDhlEcommerceEs(spaced, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDhlEcommerceEs([clone()], NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const scan = clone();
    (scan.Tracking[0] as { Code: unknown }).Code = { value: 'RS' };
    expect(() => parseDhlEcommerceEs(scan, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const empty = clone();
    empty.Tracking = [];
    expect(() => parseDhlEcommerceEs(empty, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('accepts the numbers the portal answers and nothing else', () => {
    expect(normalizeDhlEcommerceEsNumber(' 28 9999 9980 ')).toBe(NUMBER);
    expect(normalizeDhlEcommerceEsNumber('es-9999998-0')).toBe('ES99999980');
    expect(normalizeDhlEcommerceEsNumber('DE 9999 9987')).toBe('DE99999987');
    for (const number of ['280000000007', INBOUND, 'JJD00000000000000000001', '0099990099990000000001', 'JVGL9999999980', '3SABCD012345678']) {
      expect(normalizeDhlEcommerceEsNumber(number)).toBe(number);
    }
    for (const number of ['', '   ', '12345678901', 'ES000000110', 'E000000011', '00340434000000000000', '<script>']) {
      expect(() => normalizeDhlEcommerceEsNumber(number)).toThrow(InvalidInputError);
    }
  });

  it('gives every recorded code one known stage', () => {
    for (const entry of statuses.entries) {
      if (!('stage' in entry)) {
        expect(statusMapAnswer({ carrier: 'dhl-ecommerce-es', providerCode: entry.code, description: entry.wording })).toEqual({ kind: 'intentional_gap', note: entry.note });
        continue;
      }
      expect(STAGES).toContain(entry.stage);
      expect(dhlEcommerceEsStatus(entry.code, entry.wording).stage).toBe(entry.stage);
    }
    expect(dhlEcommerceEsStatus(undefined, 'In transit in')).toEqual({ movement: true, stage: 'in_transit' });
    expect(dhlEcommerceEsStatus(undefined, 'Something new')).toEqual({ movement: false });
    // The possible one-day delay, under each code that carries it: the parcel is on its way.
    for (const code of ['PE', 'NL', 'NA', 'AI']) {
      expect(dhlEcommerceEsStatus(code, 'The expected delivery date might be postponed one working day'), code)
        .toEqual({ movement: false, stage: 'in_transit' });
    }
  });
});

describe('DHL eCommerce Iberia adapter', () => {
  it('asks the gateway for the one number, in English and without a postcode', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async (url, init) => {
      calls += 1;
      const request = new URL(String(url));
      expect(request.origin + request.pathname).toBe('https://clientesparcel.dhl.es/LiveTracking.GTW/api/shipment-detail');
      expect([...request.searchParams]).toEqual([['number', NUMBER]]);
      const headers = new Headers(init?.headers);
      expect(headers.get('cultura')).toBe('en');
      expect(headers.get('accept')).toBe('application/json');
      expect(headers.get('cookie')).toBeNull();
      expect(init?.signal).toBeDefined();
      return Response.json(clone());
    };
    const result = normalizeCarrierResult(await new DhlEcommerceEsTracker({ fetcher }).fetch(' 28-9999-9980 '));
    expect(result.current_stage).toBe('delivered');
    expect(calls).toBe(1);
  });

  it('never sends an empty or foreign number', async () => {
    let calls = 0;
    const tracker = adapter(environment(async () => { calls += 1; return Response.json(clone()); }));
    expect(() => tracker.track({ number: '' })).toThrow(InvalidInputError);
    expect(() => tracker.track({ number: '00340434000000000000' })).toThrow(InvalidInputError);
    await expect(tracker.recognize?.('00340434000000000000')).resolves.toEqual({ known: false });
    expect(calls).toBe(0);
  });

  it('reads absence from the empty 204 only', async () => {
    const unknown = adapter(environment(async () => new Response(null, { status: 204 })));
    await expect(unknown.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(unknown.recognize?.(NUMBER)).resolves.toEqual({ known: false });
    const rejected = adapter(environment(async () => html(REJECTED)));
    await expect(rejected.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(rejected.recognize?.(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    const page = adapter(environment(async () => html('<html><body>Maintenance</body></html>')));
    await expect(page.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const blank = adapter(environment(async () => new Response('', { status: 200 })));
    await expect(blank.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const broken = adapter(environment(async () => new Response('{"ExpeditionNumber":', { status: 200, headers: { 'content-type': 'application/json' } })));
    await expect(broken.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('asks again after an empty 204, which the gateway also gives a shipment it holds, and reads absence only from one every time', async () => {
    const clock = fakeBudgetClock();
    const gateway = (replies: (() => Response)[], asked: string[]): typeof fetch => async (url) => {
      asked.push(new URL(String(url)).pathname);
      return (replies.shift() ?? (() => new Response(null, { status: 204 })))();
    };
    const empty = () => new Response(null, { status: 204 });
    const found: string[] = [];
    const flaky = adapter(environment(gateway([empty, empty, () => Response.json(clone())], found)));
    await expect(clock.settle(flaky.track({ number: NUMBER }))).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(found).toHaveLength(3);
    const missing: string[] = [];
    const unknown = adapter(environment(gateway([], missing)));
    await expect(clock.settle(unknown.track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing.filter((path) => path.endsWith('/shipment-detail'))).toHaveLength(4);
    // The bare 500 it gives now and then, for any number, is asked again too: it neither hides a shipment nor
    // makes an absence a failure, and 500s alone stay a failure.
    const failed = () => new Response('{"Messages":[]}', { status: 500 });
    const recovered = adapter(environment(gateway([failed, () => Response.json(clone())], [])));
    await expect(clock.settle(recovered.track({ number: NUMBER }))).resolves.toMatchObject({ current_stage: 'delivered' });
    const absent = adapter(environment(gateway([empty, failed, failed], [])));
    await expect(clock.settle(absent.track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'not_found' });
    const failing = adapter(environment(gateway([failed, failed, failed, failed], [])));
    await expect(clock.settle(failing.track({ number: NUMBER }))).rejects.toMatchObject({ status: 500 });
  });

  it('reads the empty 204 or a 503 as maintenance only while the banner fails as the gateway does', async () => {
    const clock = fakeBudgetClock();
    const OUTAGE = '{"Messages":["An error occur.Try it again."]}';
    const gateway = (banner: () => Promise<Response>, asked: string[] = []): typeof fetch => async (url) => {
      const request = new URL(String(url));
      asked.push(request.pathname + request.search);
      return request.pathname.endsWith('/api/banner') ? banner() : new Response(null, { status: 204 });
    };
    const asked: string[] = [];
    const down = adapter(environment(gateway(async () => new Response(OUTAGE, { status: 500, headers: { 'content-type': 'application/json' } }), asked)));
    await expect(clock.settle(down.track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'maintenance' });
    await expect(clock.settle(down.recognize!(NUMBER))).rejects.toMatchObject({ kind: 'maintenance' });
    expect(asked.slice(0, 5)).toEqual([...Array(4).fill(`/LiveTracking.GTW/api/shipment-detail?number=${NUMBER}`), '/LiveTracking.GTW/api/banner']);
    for (const banner of [
      async () => Response.json('Aviso'),
      async () => new Response(null, { status: 204 }),
      async () => new Response('', { status: 404 }),
      async () => { throw new TypeError('fetch failed'); },
    ]) {
      const unknown = adapter(environment(gateway(banner)));
      await expect(clock.settle(unknown.track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'not_found' });
    }
    // An outage answers the shipment with a 503 problem, and the banner with a 503 too.
    const UNAVAILABLE = '{"title":"Service Unavailable","status":503}';
    const unavailable = () => new Response(UNAVAILABLE, { status: 503, headers: { 'content-type': 'application/problem+json' } });
    const outage: string[] = [];
    const out = adapter(environment(async (url) => { outage.push(new URL(String(url)).pathname); return unavailable(); }));
    await expect(clock.settle(out.track({ number: NUMBER }))).rejects.toMatchObject({ kind: 'maintenance' });
    await expect(clock.settle(out.recognize!(NUMBER))).rejects.toMatchObject({ kind: 'maintenance' });
    expect(outage.slice(0, 2)).toEqual(['/LiveTracking.GTW/api/shipment-detail', '/LiveTracking.GTW/api/banner']);
    const late: string[] = [];
    const hurried = adapter(environment(gateway(async () => new Response(OUTAGE, { status: 500 }), late)));
    await expect(clock.settle(hurried.track({ number: NUMBER }, { budgetMs: 500 }))).rejects.toMatchObject({ kind: 'not_found' });
    expect(late).toHaveLength(1);
  });

  it('recognizes a known parcel without an instant and leaves other answers inconclusive', async () => {
    const known = adapter(environment(async () => Response.json(clone())));
    await expect(known.recognize?.(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-12T10:15:00', finished: true });
    const other = adapter(environment(async () => Response.json(structuredClone(delivered))));
    await expect(other.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    // A 503 is inconclusive while the banner still answers.
    for (const status of [409, 503]) {
      const inconclusive = adapter(environment(async (url) => new URL(String(url)).pathname.endsWith('/api/banner')
        ? Response.json('Aviso') : new Response('', { status })));
      await expect(inconclusive.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
      await expect(inconclusive.recognize?.(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    }
    const limited = adapter(environment(async () => new Response('', { status: 429 })));
    await expect(limited.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('is asked about ten digits from Spain and Portugal once the others miss them, and elsewhere only when a provider names it', () => {
    const number = '2899999980';
    expect(detectCarrierMatch(number).candidates).toContain('dhl-ecommerce-es');
    for (const countryHint of ['ES', 'PT']) {
      expect(recognitionCandidates(number, { countryHint }).find(({ carrier }) => carrier === 'dhl-ecommerce-es'), countryHint)
        .toMatchObject({ countryMatch: expect.any(String), lastResort: true });
      expect(outsideCountryLast(number, 'dhl-ecommerce-es', { countryHint }), countryHint).toBe(false);
    }
    for (const countryHint of [undefined, 'DE', 'GB', 'AR']) {
      expect(askedOnlyWhenNamed(number, 'dhl-ecommerce-es', { countryHint }), `${countryHint}`).toBe(true);
    }
  });
});
