import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SpeedpakTracker } from './adapter.js';
import { normalizeSpeedpakNumber, parseSpeedpak } from './parser.js';
import { statusMap, withoutHandoffReference } from './status.js';

const NUMBER = 'ES0000000000000UN0000000000N';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));

describe('SpeedPAK response projection', () => {
  it('binds history and a labelled last-mile handoff to the requested shipment', () => {
    const result = parseSpeedpak(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', destination_country: 'US', receiver_address: '00000 Example City',
      delivery_carrier: 'uniuni', delivery_tracking_number: 'UUS00T0000000000000', delivered_at: '2026-01-03T17:00:00Z' });
    expect(result.events).toHaveLength(5);
    expect(result.events?.[0]).toMatchObject({ stage_source: 'carrier_map', location: 'Example City, US' });
    expect(JSON.stringify(result)).not.toContain('consigneeZipCode');
    // The town is the buyer's own text: one with a street or a contact in it is left out.
    const sentTo = (consigneeCityName: unknown, consigneeZipCode?: string) => {
      const payload = fixture();
      Object.assign(payload.result.waybills[0], { consigneeCityName, consigneeZipCode });
      return parseSpeedpak(payload, NUMBER).receiver_address;
    };
    expect(sentTo('Vila de São Exemplo')).toBe('Vila de São Exemplo');
    for (const town of ['', '-', null, 7, 'Example Street 5', 'Example Street, Example City', 'buyer@example.com', 'x'.repeat(61)]) {
      expect(sentTo(town, '00000'), String(town)).toBe('00000');
      expect(sentTo(town), String(town)).toBeUndefined();
    }
  });

  it('names where the last-mile carrier left the parcel, to its owner alone', () => {
    const left = (eventDesc: string) => {
      const payload = fixture();
      Object.assign(payload.result.waybills[0], { lastStatus: eventDesc, lastStatusCn: '派送完成' });
      Object.assign(payload.result.waybills[0].traces[0], { eventDesc, eventDescCn: '派送完成' });
      return parseSpeedpak(payload, NUMBER);
    };
    for (const [wording, note] of [
      ['Delivered, Door/Yard.', 'Door/Yard'],
      ['"Delivered Door/Yard. For Delivery Issues & Tracking Support Contact GOFO at +1 000 000-0000 "', 'Door/Yard'],
      ['Delivered. Position: Front door', 'Front door'],
      ["Delivered. (Recipient's front door)", "Recipient's front door"],
      ["We've delivered your parcel to a secure location at the delivery address", 'a secure location'],
      ['Secure delivery - Enclosed porch', 'Enclosed porch'],
      ['Delivered, Left with Individual', 'Left with Individual'],
    ] as const) {
      const result = left(wording);
      expect(result, wording).toMatchObject({ current_stage: 'delivered', delivery_note: note });
      expect(viewerText(result), wording).not.toContain(note);
    }
    for (const wording of ['Delivered', "We've delivered your parcel to the delivery address", 'Secure delivery - To household']) {
      expect(left(wording), wording).not.toHaveProperty('delivery_note');
    }
    // A delivery after another round is not the first one's.
    const payload = fixture(), { traces } = payload.result.waybills[0];
    const twice = (between: object[]) => parseSpeedpak({ ...payload, result: { ...payload.result, waybills: [{ ...payload.result.waybills[0], lastStatus: 'Delivered', lastStatusCn: '派送完成',
      traces: [{ ...traces[0], eventDesc: 'Delivered', oprTimestamp: 1767546000000, oprTime: '2026-01-04 12:00:00' }, ...between, ...traces] }] } }, NUMBER);
    expect(twice([{ ...traces[1], oprTimestamp: 1767531600000 }])).toMatchObject({ current_stage: 'delivered' });
    expect(twice([{ ...traces[1], oprTimestamp: 1767531600000 }])).not.toHaveProperty('delivery_note');
    expect(twice([])).toMatchObject({ delivery_note: "Recipient's front door" });
  });

  it.each(['different', 'missing', 'duplicate', 'contradictory'])('rejects %s shipment identity', mode => {
    const payload = fixture();
    if (mode === 'different') payload.result.waybills[0].trackingNumber = 'ES9999999999999UN0000000000N';
    if (mode === 'missing') delete payload.result.waybills[0].trackingNumber;
    if (mode === 'duplicate') payload.result.waybills.push(payload.result.waybills[0]);
    if (mode === 'contradictory') payload.result.notExistsTrackingNumbers.push(NUMBER);
    expect(() => parseSpeedpak(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('requires a matching negative reply and keeps empty replies indeterminate', () => {
    expect(() => parseSpeedpak({ success: true, result: { waybills: [], notExistsTrackingNumbers: [NUMBER] } }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const payload of [{ success: false }, { success: true, result: { waybills: [], notExistsTrackingNumbers: [] } }]) {
      expect(() => parseSpeedpak(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseSpeedpak({ success: true, result: { waybills: [], notExistsTrackingNumbers: {} } }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('lists a waybill announced without a scan', () => {
    for (const traces of [undefined, null, []]) {
      const payload = fixture();
      if (traces === undefined) delete payload.result.waybills[0].traces; else payload.result.waybills[0].traces = traces;
      expect(() => parseSpeedpak(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    }
    const payload = fixture(); payload.result.waybills[0].traces = {};
    expect(() => parseSpeedpak(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an unresolved newest clock without borrowing an older instant', () => {
    const payload = fixture(); payload.result.waybills[0].traces[0].oprTimestamp = 'unknown';
    const result = parseSpeedpak(payload, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '2026-01-03 12:00:00' });
    expect(result.events?.[0]?.time).toBeUndefined();
  });

  it('hands an eBay parcel for Canada to UniUni under its JY reference', () => {
    const payload = fixture();
    for (const trace of payload.result.waybills[0].traces) {
      if (String(trace.eventDesc).startsWith('LM Carrier')) trace.eventDesc = 'LM Carrier: [UNIUNI] , LM tracking No.: [JY009V00B999999980]';
    }
    expect(parseSpeedpak(payload, NUMBER)).toMatchObject({ delivery_carrier: 'uniuni', delivery_tracking_number: 'JY009V00B999999980' });
  });

  it('does not route from conflicting or unlabelled downstream references', () => {
    const payload = fixture(); payload.result.waybills[0].traces.push({ eventDesc: 'LM Carrier: [Uni Uni] , LM tracking No.：[UUS00T1111111111111]' });
    expect(parseSpeedpak(payload, NUMBER).delivery_tracking_number).toBeUndefined();
    payload.result.waybills[0].traces.splice(2, 1); payload.result.waybills[0].traces.pop();
    payload.result.waybills[0].traces.push({ eventDesc: 'Reference UUS00T0000000000000' });
    expect(parseSpeedpak(payload, NUMBER).delivery_tracking_number).toBeUndefined();
  });

  it('names PostNL for a hand-off to "Nl Post" with a PostNL reference', () => {
    const payload = fixture();
    for (const trace of payload.result.waybills[0].traces) {
      if (String(trace.eventDesc).startsWith('LM Carrier')) trace.eventDesc = 'LM Carrier: [Nl Post] , LM tracking No.：[RR000000005NL]';
    }
    expect(parseSpeedpak(payload, NUMBER)).toMatchObject({ delivery_carrier: 'spring-gds', delivery_tracking_number: 'RR000000005NL' });
  });

  it('classifies a last-mile carrier\'s wording by SpeedPAK\'s own Chinese label', () => {
    const payload = JSON.parse(readFileSync(new URL('./fixtures/last-mile.json', import.meta.url), 'utf8'));
    const result = parseSpeedpak(payload, 'EE0000000000000UN00000000G0N');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-10-03T14:42:25Z',
      delivery_carrier: 'usps', delivery_tracking_number: '9214490000000000000003' });
    expect(result.events?.map(event => event.stage)).toEqual([
      'delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted', 'accepted', 'registered',
    ]);
    // The record of the last-mile carrier keeps the pick-up's stage as a notice.
    expect(result.events?.[4]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
  });

  it("reads SpeedX's attempt relayed without SpeedPAK's label as a failed attempt", () => {
    const payload = fixture();
    payload.result.waybills[0].traces[0] = { eventDesc: 'Attempted Delivery: No access', oprTimestamp: 1767362400000 };
    payload.result.waybills[0].lastStatus = 'Attempted Delivery: No access';
    const result = parseSpeedpak(payload, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(result.events?.[0]).toMatchObject({ stage: 'failed_attempt', stage_source: 'carrier_map' });
    expect(statusMap.stage(null, 'attempted delivery: no access')).toBe('failed_attempt');
  });

  it("reads PF Logistics' onboard scan, relayed in quotes, as out for delivery", () => {
    const payload = fixture();
    payload.result.waybills[0].traces[0] = { eventDesc: '"Onboard ready for delivery"', eventDescCn: '尝试派送', oprTimestamp: 1767362400000 };
    payload.result.waybills[0].lastStatus = '"Onboard ready for delivery"';
    payload.result.waybills[0].lastStatusCn = '尝试派送';
    const result = parseSpeedpak(payload, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(result.events?.[0]).toMatchObject({ stage: 'out_for_delivery', stage_source: 'carrier_map' });
    expect(statusMap.stage(null, '"onboard ready for delivery"')).toBe('out_for_delivery');
  });

  it("reads the destination post's customs release, delivery office and held item in the UPU's English", () => {
    const payload = fixture();
    payload.result.waybills[0].traces[0] = { eventDesc: 'The item is being held, addressee being notified', oprTimestamp: 1767362400000 };
    payload.result.waybills[0].lastStatus = 'The item is being held, addressee being notified';
    const result = parseSpeedpak(payload, NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(result.events?.[0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'carrier_map' });
    for (const [description, stage] of [['Item is cleared by customs', 'in_transit'], ['Arrival at Delivery Post Office', 'in_transit'],
      ['The item is being held, addressee being notified', 'ready_for_pickup']] as const) {
      expect(statusMapAnswer({ carrier: 'speedpak', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads the freight station's pick-up notice and the parcel's recovery from the airline, after the landing, as in transit", () => {
    for (const description of ['The freight station has issued a pick-up notice', 'Your parcel had been recovery from Airline']) {
      const payload = fixture();
      payload.result.waybills[0].traces[0] = { eventDesc: description, oprTimestamp: 1767362400000 };
      payload.result.waybills[0].lastStatus = description;
      expect(parseSpeedpak(payload, NUMBER).events?.[0], description).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'speedpak', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads FedEx's scans, relayed in its words, as FedEx's map does", () => {
    for (const [description, stage] of [['Shipment information sent to FedEx', 'registered'], ['Picked up', 'accepted'], ['Arrived at FedEx hub', 'in_transit'], ['Departed FedEx hub', 'in_transit'],
      ['At local FedEx facility', 'in_transit'], ['Left FedEx origin facility', 'in_transit'], ['International shipment release - Import', 'in_transit'], ['At destination sort facility', 'in_transit'], ['On the way', 'in_transit']] as const) {
      const payload = fixture();
      payload.result.waybills[0].traces[0] = { eventDesc: description, oprTimestamp: 1767362400000 };
      payload.result.waybills[0].lastStatus = description;
      expect(parseSpeedpak(payload, NUMBER).events?.[0], description).toMatchObject({ stage, stage_source: 'carrier_map' });
      for (const carrier of ['speedpak', 'fedex']) {
        expect(statusMapAnswer({ carrier, providerCode: null, description }), `${carrier} ${description}`).toEqual({ kind: 'mapped', stage });
      }
    }
  });

  it("reads SwiftX's first hub, relayed in its words, as SwiftX's map does", () => {
    const payload = fixture();
    payload.result.waybills[0].traces[0] = { eventDesc: 'Arrived at Origin Hub', oprTimestamp: 1767362400000 };
    payload.result.waybills[0].lastStatus = 'Arrived at Origin Hub';
    expect(parseSpeedpak(payload, NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    for (const [carrier, providerCode] of [['speedpak', null], ['swiftx', 'PICKUP_ARRIVAL_SCAN']] as const) {
      expect(statusMapAnswer({ carrier, providerCode, description: 'Arrived at Origin Hub' }), carrier).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads the hand-over to the last-mile carrier and its local facility, after the import clearance, as in transit, not the round or the delivery", () => {
    for (const description of ['Your package has been handed over to the courier supplier', 'Delivered to Local Facility', 'Delivered to last mile supplier']) {
      const payload = fixture();
      payload.result.waybills[0].traces[0] = { eventDesc: description, oprTimestamp: 1767362400000 };
      payload.result.waybills[0].lastStatus = description;
      expect(parseSpeedpak(payload, NUMBER), description).toMatchObject({ current_stage: 'in_transit' });
      expect(parseSpeedpak(payload, NUMBER).events?.[0], description).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'speedpak', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads a partner's scan SpeedPAK relays under a zero offset on its country's clock, and stated offsets as given", () => {
    const payload = fixture();
    const trace = (oprTime: string, oprTimeZone: string, oprTimestamp: number, eventDesc: string, oprCity: string, oprCountry: string) =>
      ({ eventDesc, oprCity, oprCountry, oprTime, oprTimeZone, oprTimestamp });
    payload.result.waybills[0].traces = [
      trace('2026-11-10 15:40:00', '0', Date.UTC(2026, 10, 10, 15, 40), 'Arrival at Destination Countries', 'Example City', 'CZ'),
      trace('2026-11-06 13:05:00', '1', Date.UTC(2026, 10, 6, 12, 5), 'The item is received by PostNL', 'Example City', 'NL'),
      trace('2026-11-04 14:25:00', '0', Date.UTC(2026, 10, 4, 14, 25), 'The freight handler collected the shipment at the airport', 'Example City', 'NL'),
      trace('2026-11-03 16:20:00', '0', Date.UTC(2026, 10, 3, 16, 20), 'Arrived at Destination Hub', 'Example City', 'US'),
      trace('2026-11-02 19:50:00', '8', Date.UTC(2026, 10, 2, 11, 50), 'Departed from Origin Country', '', 'HK'),
    ];
    payload.result.waybills[0].lastStatus = 'Arrival at Destination Countries';
    expect(parseSpeedpak(payload, NUMBER).events?.map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis])).toEqual([
      ['2026-11-10T15:40:00+01:00', 'Europe/Prague', 'place'],
      ['2026-11-06T12:05:00Z', undefined, undefined],
      ['2026-11-04T14:25:00+01:00', 'Europe/Amsterdam', 'place'],
      // A country of several clocks keeps the instant SpeedPAK gives.
      ['2026-11-03T16:20:00Z', undefined, undefined],
      ['2026-11-02T11:50:00Z', undefined, undefined],
    ]);
    expect(sameInstantIdentityPolicy('speedpak', { supportsScanMatching: true })).toMatchObject({ relabelledFrom: 'UTC' });
  });

  it("places the arrival in the country of destination in the consignee's country, at the instant it had, and once when the reply lists it at both", () => {
    const payload = fixture();
    const trace = (oprTime: string, eventDesc: string, oprCountry: string) =>
      ({ eventDesc, oprCountry, oprTime, oprTimeZone: '0', oprTimestamp: Date.parse(`${oprTime.replace(' ', 'T')}Z`) });
    payload.result.waybills[0].consigneeCountryCode = 'PT';
    payload.result.waybills[0].traces = [
      trace('2026-03-10 09:20:00', 'Arrival at Destination Countries', 'NL'),
      trace('2026-03-10 09:15:00', 'Arrival at Destination Countries', 'NL'),
      trace('2026-03-10 09:15:00', 'Arrival at Destination Countries', 'PT'),
      trace('2026-03-10 09:15:00', 'The consignment has arrived in the country of destination', 'NL'),
      trace('2026-03-06 07:30:00', 'Departed from Destination DC', 'NL'),
    ];
    payload.result.waybills[0].lastStatus = 'Arrival at Destination Countries';
    expect(parseSpeedpak(payload, NUMBER).events?.map(({ time, location, description }) => [time, location, description])).toEqual([
      ['2026-03-10T09:20:00+01:00', 'PT', 'Arrival at Destination Countries'],
      ['2026-03-10T09:15:00+00:00', 'PT', 'Arrival at Destination Countries'],
      ['2026-03-10T09:15:00+01:00', 'PT', 'The consignment has arrived in the country of destination'],
      ['2026-03-06T07:30:00+01:00', 'NL', 'Departed from Destination DC'],
    ]);
    // Without the consignee's country, the scan keeps the place it states.
    delete payload.result.waybills[0].consigneeCountryCode;
    expect(parseSpeedpak(payload, NUMBER).events?.[0]).toMatchObject({ location: 'NL' });
    // The row stored in the Netherlands takes the destination, and no other scan does.
    const policy = sameInstantIdentityPolicy('speedpak', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Arrival at Destination Countries', location: 'NL', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: 'PT' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'PT' }, { ...stored, location: 'Example City, NL' })).toBe(false);
    const leaving = { ...stored, description: 'Departed from Destination DC' };
    expect(policy?.matches?.({ ...leaving, location: 'PT' }, leaving)).toBe(false);
  });

  it("stages a parcel waiting at the post, a failed round, DHL Express's payment hold, a post's round and the depot's hand-over to its courier", () => {
    for (const [description, label, stage] of [
      ['Ready for pickup', '等待自提', 'ready_for_pickup'], ['Synthetic wording of a parcel to collect', '等待自提', 'ready_for_pickup'],
      ['DELIVERY_EXCEPTION', '其他异常', 'exception'],
      ['On hold awaiting for payment of shipment related fees', '暂停/扣留等待付款', 'customs'],
      ['ITEM IN DELIVERY', '尾程转运中', 'out_for_delivery'], ['Out For Delivery To Courier', '开始派送', 'in_transit'],
    ] as const) {
      const payload = fixture();
      payload.result.waybills[0].traces[0] = { eventDesc: description, eventDescCn: label, oprTimestamp: 1767362400000 };
      Object.assign(payload.result.waybills[0], { lastStatus: description, lastStatusCn: label });
      const result = parseSpeedpak(payload, NUMBER);
      expect(result, description).toMatchObject({ current_stage: stage });
      expect(result.events?.[0], description).toMatchObject({ stage, stage_source: 'carrier_map' });
      if (!description.startsWith('Synthetic')) {
        expect(statusMapAnswer({ carrier: 'speedpak', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      }
    }
  });

  it("names PF Logistics by the name SpeedPAK misspells", () => {
    const payload = fixture();
    for (const trace of payload.result.waybills[0].traces) {
      if (String(trace.eventDesc).startsWith('LM Carrier')) trace.eventDesc = 'LM Carrier: [Parcel Freight Logistics Pty Ltc] , LM tracking No.: [NEXAU9999999980YQ]';
    }
    expect(parseSpeedpak(payload, NUMBER)).toMatchObject({ delivery_carrier: 'pflogistics', delivery_tracking_number: 'NEXAU9999999980YQ' });
  });

  it("keeps the instant SpeedPAK gives a scan of bpost's, or of La Poste's after it, relayed under a zero offset", () => {
    const payload = fixture();
    const trace = (oprTime: string, oprTimeZone: string, oprTimestamp: number, eventDesc: string, oprCity: string, oprCountry: string) =>
      ({ eventDesc, oprCity, oprCountry, oprTime, oprTimeZone, oprTimestamp });
    payload.result.waybills[0].traces = [
      trace('2026-12-05 11:16:58', '0', Date.UTC(2026, 11, 5, 11, 16, 58), 'DELIVERED', 'FR', 'FR'),
      trace('2026-12-01 06:01:17', '0', Date.UTC(2026, 11, 1, 6, 1, 17), 'PARCEL IS HANDLED', 'BE', 'FR'),
      trace('2026-11-23 14:46:22', '8', Date.UTC(2026, 10, 23, 6, 46, 22), 'LM Carrier: [Bpost] , LM tracking No.: [CE000000000BE]', '', ''),
    ];
    payload.result.waybills[0].lastStatus = 'DELIVERED';
    // La Poste's own tracker has the delivery at 12:24:29+01:00.
    expect(parseSpeedpak(payload, NUMBER).events?.map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis])).toEqual([
      ['2026-12-05T11:16:58Z', undefined, undefined],
      ['2026-12-01T06:01:17Z', undefined, undefined],
      ['2026-11-23T06:46:22Z', undefined, undefined],
    ]);
  });

  it('keeps a destination hand-off\'s departures and arrivals moving by their labels', () => {
    const payload = fixture();
    const traces = payload.result.waybills[0].traces;
    const later = traces[0].oprTimestamp;
    traces.splice(0, 0,
      { eventDesc: 'The consignment has reached the destination country', eventDescCn: '目的国小包收货确认', oprTimestamp: later + 3_000, oprCountry: 'US' },
      { eventDesc: 'Left the destination depot', eventDescCn: '离开分拨站点', oprTimestamp: later + 2_000, oprCountry: 'US' },
      // A generic transfer label carries a partner's pickups and failures alike, so its wording decides.
      { eventDesc: 'We were unable to deliver your parcel', eventDescCn: '包裹转运', oprTimestamp: later + 1_000, oprCountry: 'US' });
    const result = parseSpeedpak(payload, NUMBER);
    expect(result.events?.slice(0, 3).map(event => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], [undefined, undefined],
    ]);
  });

  it('names a partner only when its detection offers the reference', () => {
    const payload = fixture();
    payload.result.waybills[0].traces[2].eventDesc = 'LM Carrier: [USPS] , LM tracking No.: [UUS00T0000000000000]';
    const result = parseSpeedpak(payload, NUMBER);
    expect(result.delivery_tracking_number).toBe('UUS00T0000000000000');
    expect(result.delivery_carrier).toBeUndefined();
  });

  it('tracks an EX number DHL Express carries, staged by its labels, and names DHL Express for the waybill', () => {
    const number = 'EX0000000000000DL00000000A0N';
    const scans: [string, string, string?][] = [
      ['Awaiting collection by the consignee', '等待收货人取货', 'IT'],
      ['Delivery attempted but no response at Consignee address', '无人在家', 'IT'],
      ['Shipment is out with courier for delivery', '由递送快递员携带', 'IT'],
      ['Arrived at DHL Delivery Facility  EXAMPLE CITY-ITALY', '到达配送中心', 'IT'],
      ['Clearance processing complete at EXAMPLE HUB-ITALY', '清关放行', 'IT'],
      ['Arrived at DHL Sort Facility  EXAMPLE HUB-ITALY', '到达操作中心', 'IT'],
      ['Shipment has departed from a DHL facility OSAKA-JAPAN', '离开操作中心', 'JP'],
      ['LM Carrier: [DHL] , LM tracking No.: [1234567891]', '尾程供应商信息'],
      ['Processed at OSAKA-JAPAN', '服务站已处理', 'JP'],
      ['Processed at OSAKA-JAPAN', '已取件', 'JP'],
      ['Order Created', '订单已创建', 'JP'],
    ];
    const traces = scans.map(([eventDesc, eventDescCn, oprCountry], index) => ({ eventDesc, eventDescCn, oprTimestamp: 1767362400000 - index * 3_600_000, ...(oprCountry ? { oprCountry } : {}) }));
    const payload = { success: true, result: { notExistsTrackingNumbers: [], waybills: [{ trackingNumber: number, consigneeCountryCode: 'IT',
      lastStatus: 'Awaiting collection by the consignee', lastStatusCn: '等待收货人取货', traces }] } };
    const result = parseSpeedpak(payload, number);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', destination_country: 'IT',
      delivery_carrier: 'dhl-express', delivery_tracking_number: '1234567891' });
    expect(result.events?.map(event => event.stage)).toEqual([
      'ready_for_pickup', 'failed_attempt', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered',
    ]);
    expect(result.events?.[7]).toMatchObject({ description: 'Delivery carrier: DHL', original_description: 'LM Carrier: [DHL]' });
    expect(normalizeSpeedpakNumber(number.toLowerCase())).toBe(number);
    // eBay Japan names EE, EM and EX; the other letters after E open no SpeedPAK number.
    const japanese = `EM${number.slice(2)}`;
    expect(normalizeSpeedpakNumber(japanese)).toBe(japanese);
    expect(() => normalizeSpeedpakNumber(`EK${number.slice(2)}`)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    for (const own of [number, japanese]) expect(detectCarrierMatch(own)).toMatchObject({ carrier: 'speedpak', confidence: 'high' });
  });

  it('rejects malformed scans and bounds history', () => {
    for (const row of [null, {}, { eventDesc: [] }]) {
      const payload = fixture(); payload.result.waybills[0].traces.unshift(row);
      expect(() => parseSpeedpak(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const payload = fixture(); payload.result.waybills[0].traces = Array.from({ length: 1001 }, () => payload.result.waybills[0].traces[0]);
    expect(() => parseSpeedpak(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('SpeedPAK retrieval', () => {
  it('uses one anonymous official request and passes cancellation through', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://azure-cn.orangeconnex.com/oc/capricorn-website/website/v1/tracking/traces');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ trackingNumbers: [NUMBER], language: 'en-US' }) });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(normalizeSpeedpakNumber('es-0000000000000un0000000000n')).toBe(NUMBER);
  });

  it.each(['123', `${NUMBER},OTHER`, `${NUMBER}&query=OTHER`, 'ESABCDEFGHIJKLMNOPQRSTUVWXYZ', 'ESQ8TN2WB5RK9LM3XV7HC4JD6FG1'])('rejects invalid input %s without I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new SpeedpakTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s separate from parcel absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new SpeedpakTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
  });

  it('honors an already aborted signal and limits streaming responses', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new SpeedpakTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new SpeedpakTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});

describe('SpeedPAK hand-off wording', () => {
  const routed = 'LM Carrier: [DHL eCommerce] , LM tracking No.: [420000009214490000000000000003]';
  const trimmed = 'LM Carrier: [DHL eCommerce] , LM tracking No.: [9214490000000000000003]';
  const shown = 'Delivery carrier: DHL eCommerce';

  it('drops the ZIP code a USPS routing barcode opens with', () => {
    const payload = fixture();
    payload.result.waybills[0].traces[2] = { eventDesc: routed, eventDescCn: '尾程供应商:[DHL eCommerce] , 尾程跟踪号：[420000009214490000000000000003]', oprTimestamp: 1767362400000 };
    const result = parseSpeedpak(payload, NUMBER);
    expect(result.events?.[2]?.description).toBe(shown);
    // DHL eCommerce's detection does not offer the bare USPS number, so no partner is named.
    expect(result.delivery_tracking_number).toBe('9214490000000000000003');
    expect(result.delivery_carrier).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('42000000');
  });

  it('drops the ZIP code from the summary when the hand-off line is the newest scan', () => {
    const payload = fixture();
    payload.result.waybills[0].lastStatus = routed;
    const result = parseSpeedpak(payload, NUMBER);
    expect(result.last_status_text).toBe(shown);
    expect(JSON.stringify(result)).not.toContain('42000000');
  });

  it('reads the hand-off line as a notice on the stage of the scan before it, in English or Chinese', () => {
    // SpeedPAK records the last-mile carrier at the second of a scan in the origin country, days before the hand-over.
    const payload = fixture();
    expect(parseSpeedpak(payload, NUMBER).events?.[2]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    payload.result.waybills[0].traces[2] = { eventDesc: '尾程供应商:[Uni Uni] , 尾程跟踪号：[UUS00T0000000000000]', oprTimestamp: 1767362400000 };
    expect(parseSpeedpak(payload, NUMBER).events?.[2]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    // As the summary, it leaves the parcel where the scan before it put it.
    payload.result.waybills[0].traces.splice(0, 2);
    payload.result.waybills[0].lastStatus = trimmed;
    expect(parseSpeedpak(payload, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    // A line without its reference names no hand-off.
    payload.result.waybills[0].traces[0].eventDesc = 'LM Carrier: [Uni Uni] , LM tracking No.: []';
    payload.result.waybills[0].lastStatus = 'LM Carrier: [Uni Uni] , LM tracking No.: []';
    expect(parseSpeedpak(payload, NUMBER)).toMatchObject({ status: 'unknown' });
  });

  it('lets a hand-off line stored with the routing barcode take the trimmed wording', () => {
    const policy = sameInstantIdentityPolicy('speedpak', { supportsScanMatching: true });
    expect(sameInstantIdentityPolicy('speedpak')).toBeUndefined();
    const stored = { stage: '', description: routed, location: '', providerCode: '' };
    const incoming = { ...stored, description: trimmed };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    // Nothing else: an unchanged scan, another place or another reference.
    expect(policy?.matches?.(incoming, incoming)).toBe(false);
    expect(policy?.matches?.(incoming, { ...stored, location: 'Example Hub, US' })).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: trimmed.replace('0003]', '0004]') }, stored)).toBe(false);
  });

  it('shows the hand-off line as the delivery carrier it names, without the reference the hand-off carries, and lets a row stored in its words take that line', () => {
    const payload = fixture();
    payload.result.waybills[0].traces[2] = { eventDesc: trimmed, eventDescCn: '尾程供应商信息', oprTimestamp: 1767362400000 };
    const result = parseSpeedpak(payload, NUMBER);
    expect(result.events?.[2]).toMatchObject({ description: shown, stage: 'accepted', stage_source: 'none' });
    expect(result.delivery_tracking_number).toBe('9214490000000000000003');
    expect(JSON.stringify(result.events)).not.toContain('9214490000000000000003');
    // In Chinese too; a line without a reference stays as written.
    payload.result.waybills[0].traces[2] = { eventDesc: '尾程供应商:[Uni Uni] , 尾程跟踪号：[UUS00T0000000000000]', oprTimestamp: 1767362400000 };
    expect(parseSpeedpak(payload, NUMBER).events?.[2]).toMatchObject({ description: 'Delivery carrier: Uni Uni', original_description: '尾程供应商:[Uni Uni]', stage: 'accepted' });
    expect(withoutHandoffReference('LM Carrier: [Uni Uni] , LM tracking No.: []')).toBe('LM Carrier: [Uni Uni] , LM tracking No.: []');
    expect(withoutHandoffReference('Package Received')).toBe('Package Received');
    // The map leaves the line as shown to the stage before it, on purpose.
    expect(statusMap.stage(null, normalizeStatusWording(shown))).toBeUndefined();
    for (const line of [shown, 'LM Carrier: [DHL eCommerce]', trimmed]) {
      expect(statusGapNote(statusMap, null, normalizeStatusWording(line)), line).toMatch(/keeps the stage/);
    }
    const policy = sameInstantIdentityPolicy('speedpak', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: shown, location: '', providerCode: '' };
    for (const description of [trimmed, routed, 'LM Carrier: [DHL eCommerce]', '尾程供应商:[DHL eCommerce]']) expect(policy?.matches?.(incoming, { ...incoming, description })).toBe(true);
    // Not another carrier's line, another place, or a line that had no reference.
    expect(policy?.matches?.({ ...incoming, description: 'Delivery carrier: USPS' }, { ...incoming, description: trimmed })).toBe(false);
    expect(policy?.matches?.(incoming, { ...incoming, description: trimmed, location: 'Example Hub, US' })).toBe(false);
    expect(policy?.matches?.(incoming, incoming)).toBe(false);
  });

  it("shows SpeedPAK's Chinese sent as the English wording in English, and a partner's scan in the country it names as its city, not where it departs for", () => {
    const payload = fixture();
    const traces = payload.result.waybills[0].traces;
    const later = traces[0].oprTimestamp;
    traces.splice(0, 0,
      { eventDesc: '货物运输中', eventDescCn: '货物运输中', oprTimestamp: later + 4_000 },
      { eventDesc: 'DEPARTURE TO COUNTRY OF DESTINATION', eventDescCn: '', oprTimestamp: later + 3_000, oprCountry: 'FR' },
      { eventDesc: 'DEPARTURE TO COUNTRY OF DESTINATION', eventDescCn: '', oprTimestamp: later + 2_000, oprCity: 'BE', oprCountry: 'FR' },
      { eventDesc: 'PARCEL IS HANDLED', eventDescCn: '', oprTimestamp: later + 1_000, oprCity: 'BE', oprCountry: 'FR' });
    payload.result.waybills[0].lastStatus = '货物运输中';
    const result = parseSpeedpak(payload, NUMBER);
    expect(result).toMatchObject({ last_status_text: 'In transit', current_stage: 'in_transit' });
    expect(result.events?.[0]).toMatchObject({ description: 'In transit', stage: 'in_transit', stage_source: 'carrier_map' });
    // A departure for the destination country placed only in it has no place.
    expect(result.events?.[1]).toEqual(expect.not.objectContaining({ location: expect.anything() }));
    expect(result.events?.[2]).toMatchObject({ description: 'DEPARTURE TO COUNTRY OF DESTINATION', location: 'BE' });
    expect(result.events?.[3]).toMatchObject({ description: 'PARCEL IS HANDLED', location: 'BE' });
    // A town keeps its country.
    expect(result.events?.[4]).toMatchObject({ location: 'Example City, US' });
  });

  it('lets a row stored in Chinese, or with the destination after the code, take the English or the code alone', () => {
    const policy = sameInstantIdentityPolicy('speedpak', { supportsScanMatching: true });
    const chinese = { stage: 'in_transit', description: '货物运输中', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...chinese, description: 'In transit' }, chinese)).toBe(true);
    expect(policy?.matches?.({ ...chinese, description: 'Arrival scan' }, chinese)).toBe(false);
    const placed = { stage: 'in_transit', description: 'PARCEL IS HANDLED', location: 'BE, FR', providerCode: '' };
    expect(policy?.matches?.({ ...placed, location: 'BE' }, placed)).toBe(true);
    expect(policy?.matches?.({ ...placed, location: 'FR' }, placed)).toBe(false);
    expect(policy?.matches?.({ ...placed, location: 'Example City' }, { ...placed, location: 'Example City, US' })).toBe(false);
  });
});
