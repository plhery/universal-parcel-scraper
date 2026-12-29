import { describe, expect, it } from 'vitest';
import { InvalidInputError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { STAGES } from '../../core/status/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import fixture from './fixtures/collected.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { adapter } from './adapter.js';
import { normalizeDhlEcommerceNlNumber, parseDhlEcommerceNl, parseDhlEcommerceNlDetails, parseDhlEcommerceNlNotFound } from './parser.js';
import { dhlEcommerceNlStatus, startsReturn } from './status.js';

const NUMBER = 'JVGL09999999000000000000';
const MISSING = 'No parcel found for the given key(s)';
const clone = () => structuredClone(fixture);
const environment = (fetcher: typeof fetch) => ({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {}, fetcher });

describe('DHL eCommerce Netherlands parser', () => {
  it('reads a parcel collected at a ServicePoint, newest scan first', () => {
    const result = normalizeCarrierResult(parseDhlEcommerceNl(clone(), NUMBER));
    expect(result.status).toBe('delivered');
    expect(result.current_stage).toBe('delivered');
    expect(result.last_status_text).toBe('Collected at DHL ServicePoint by the recipient');
    expect(result.last_update).toBe('2026-04-03T10:42:00.269Z');
    expect(result.delivered_at).toBe('2026-04-03T10:42:00.269Z');
    expect(result.expected_delivery).toBeNull();
    expect(result.events).toHaveLength(11);
    expect(result.events?.[0]).toMatchObject({ provider_code: 'COLLECTED_AT_PARCELSHOP', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events?.at(-1)).toMatchObject({ provider_code: 'PRENOTIFICATION_RECEIVED', stage: 'registered' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'in_transit', 'in_transit',
      'failed_attempt', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted', 'registered', 'registered']);
  });

  it('keeps the newest planned window or expected moment while the parcel is on its way', () => {
    const upTo = (count: number) => {
      const payload = clone();
      payload[0]!.events = payload[0]!.events.slice(0, count);
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      return parseDhlEcommerceNl(payload, NUMBER);
    };
    expect(upTo(4)).toMatchObject({ status: 'in_transit', expected_delivery: null });
    expect(upTo(4)).not.toHaveProperty('expected_delivery_from');
    expect(upTo(5)).toMatchObject({ expected_delivery_from: '2026-04-02T10:00:00+02:00', expected_delivery: '2026-04-02T18:00:00+02:00' });
    // A later moment replaces the window, and a new plan after a missed delivery replaces the moment.
    expect(upTo(6)).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-04-02T14:00:00+02:00' });
    expect(upTo(6)).not.toHaveProperty('expected_delivery_from');
    expect(upTo(6).delivered_at).toBeUndefined();
    expect(upTo(7)).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-04-02T14:00:00+02:00' });
    expect(upTo(8)).toMatchObject({ expected_delivery: '2026-04-03T14:00:00+02:00' });
    // At the ServicePoint the moment is when it can be collected, not an estimate.
    expect(upTo(10)).toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: null });
    expect(upTo(10).events).toHaveLength(10);
  });

  it('drops an estimate a later scan has passed or that does not read', () => {
    const withEstimate = (estimate: Record<string, string>, later?: string) => {
      const payload = clone();
      payload[0]!.events = payload[0]!.events.slice(0, 4);
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      payload[0]!.events.push({ category: 'UNDERWAY', localTimestamp: '2026-04-02T06:40:11+02:00', leg: { network: 'ECOMMERCE' },
        status: 'INFORMATION_ON_DELIVERY_TRANSMITTED', timestamp: '2026-04-02T04:40:11Z', type: 'PIECE_EVENT', ...estimate });
      if (later) payload[0]!.events.push({ category: 'UNDERWAY', localTimestamp: later, leg: { network: 'ECOMMERCE' },
        status: 'PARCEL_SORTED_AT_HUB', timestamp: later, type: 'PIECE_EVENT' });
      return parseDhlEcommerceNl(payload, NUMBER);
    };
    const moment = { momentIndication: '2026-04-02T14:00:00+02:00' };
    expect(withEstimate(moment, '2026-04-02T13:59:00+02:00').expected_delivery).toBe('2026-04-02T14:00:00+02:00');
    expect(withEstimate(moment, '2026-04-02T14:01:00+02:00').expected_delivery).toBeNull();
    // The page reads the window first when a scan carries both.
    expect(withEstimate({ ...moment, plannedDeliveryTimeframe: '2026-04-02T10:00:00+02:00/2026-04-02T12:00:00+02:00' }))
      .toMatchObject({ expected_delivery_from: '2026-04-02T10:00:00+02:00', expected_delivery: '2026-04-02T12:00:00+02:00' });
    expect(withEstimate({ plannedDeliveryTimeframe: '2026-04-02T10:00:00+02:00/2026-04-02T10:00:00+02:00' })).not.toHaveProperty('expected_delivery_from');
    // A clock without an offset keeps only its day.
    expect(withEstimate({ momentIndication: '2026-04-02T14:00:00' }).expected_delivery).toBe('2026-04-02');
    expect(withEstimate({ plannedDeliveryTimeframe: '2026-04-02T10:00:00/2026-04-02T18:00:00' })).toMatchObject({ expected_delivery: '2026-04-02' });
    for (const unreadable of [{ momentIndication: 'soon' }, { plannedDeliveryTimeframe: '2026-04-02T18:00:00+02:00/2026-04-02T10:00:00+02:00' },
      { plannedDeliveryTimeframe: '2026-04-02T10:00:00+02:00/2026-04-02T12:00:00+02:00/2026-04-02T14:00:00+02:00' }]) {
      // An unreadable newer estimate does not bring back an older one.
      const payload = clone();
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      const events: Record<string, unknown>[] = payload[0]!.events.slice(0, 5);
      Object.assign(events[4]!, { plannedDeliveryTimeframe: undefined }, unreadable);
      events.splice(4, 0, { ...events[3]!, status: 'INFORMATION_ON_DELIVERY_TRANSMITTED',
        plannedDeliveryTimeframe: '2026-04-02T10:00:00+02:00/2026-04-02T18:00:00+02:00' });
      const result = parseDhlEcommerceNl([{ ...payload[0], events }], NUMBER);
      expect(result.expected_delivery, JSON.stringify(unreadable)).toBeNull();
      expect(result).not.toHaveProperty('expected_delivery_from');
    }
  });

  it.each(['MISSORT', 'MIS_ROUTED'])('drops the day planned before a wrong sorting (%s) until a new one is planned', (status) => {
    const window = (day: string) => ({ plannedDeliveryTimeframe: `${day}T10:00:00+02:00/${day}T18:00:00+02:00` });
    const scan = (code: string, timestamp: string, more = {}) => ({ category: 'UNDERWAY', status: code, timestamp, type: 'PIECE_EVENT', ...more });
    const missorted = [...clone()[0]!.events.slice(0, 4), scan('DELIVERY_PLANNED_IN_ROUTE', '2026-04-02T01:10:00Z', window('2026-04-02')),
      scan(status, '2026-04-02T04:40:00Z')];
    const parse = (...events: unknown[]) => parseDhlEcommerceNl([{ ...clone()[0], deliveredAt: undefined, events }], NUMBER);
    for (const events of [missorted, [...missorted, scan('PARCEL_SORTED_AT_HUB', '2026-04-02T12:00:00Z')]]) {
      expect(parse(...events)).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
      expect(parse(...events)).not.toHaveProperty('expected_delivery_from');
    }
    expect(parse(...missorted, scan('INFORMATION_ON_DELIVERY_TRANSMITTED', '2026-04-02T20:09:00Z', window('2026-04-03'))))
      .toMatchObject({ expected_delivery_from: '2026-04-03T10:00:00+02:00', expected_delivery: '2026-04-03T18:00:00+02:00' });
  });

  it('does not let a later notice undo a delivery', () => {
    const payload = clone();
    payload[0]!.events.push({ category: 'UNDERWAY', localTimestamp: '2026-04-03T13:00:00+02:00', leg: { network: 'ECOMMERCE' },
      status: 'IMAGE_AVAILABLE', timestamp: '2026-04-03T11:00:00Z', type: 'PIECE_EVENT' });
    const result = parseDhlEcommerceNl(payload, NUMBER);
    expect(result.current_stage).toBe('delivered');
    expect(result.last_update).toBe('2026-04-03T11:00:00Z');
  });

  it('keeps a parcel waiting at a ServicePoint when its notice fails, and the courier hand-over out for delivery', () => {
    const payload = clone();
    payload[0]!.events = payload[0]!.events.slice(0, 10);
    payload[0]!.events[9]!.status = 'NOTIFICATION_FOR_PARCELSHOP_COLLECTION_HAS_FAILED';
    expect(parseDhlEcommerceNl(payload, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    payload[0]!.events = payload[0]!.events.slice(0, 6);
    payload[0]!.events[5]!.status = 'PARCEL_HANDED_OVER_TO_COURIER';
    expect(parseDhlEcommerceNl(payload, NUMBER)).toMatchObject({ status: 'out_for_delivery', last_status_text: 'Handed over to the courier' });
  });

  it('keeps the stage through a late drop-off scan and a request of the recipient', () => {
    const at = (...codes: string[]) => {
      const payload = clone();
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      const scan = payload[0]!.events[0]!;
      payload[0]!.events = codes.map((status, index) => ({ ...scan, category: 'IN_DELIVERY', status,
        timestamp: `2026-04-01T10:00:0${index}Z`, localTimestamp: `2026-04-01T12:00:0${index}+02:00` }));
      return parseDhlEcommerceNl(payload, NUMBER);
    };
    const ready = 'NOTIFICATION_FOR_PARCELSTATION_COLLECTION_HAS_BEEN_SENT';
    const waiting = at('LOAD_VEHICLE', ready, 'DELIVERED_AT_PARCELSHOP');
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Parcel delivered in DHL Locker and is ready for collection',
      last_update: '2026-04-01T10:00:02Z' });
    expect(waiting.events!.map((event) => event.stage)).toEqual(['ready_for_pickup', 'ready_for_pickup', 'out_for_delivery']);
    expect(at('LOAD_VEHICLE', 'DELIVERED_AT_PARCELSHOP')).toMatchObject({ current_stage: 'in_transit' });
    const wish = 'INTERVENTION_RECEIVER_REQUESTS_RING_DOORBELL_THEN_SAFEPLACE';
    expect(at('LOAD_VEHICLE', wish)).toMatchObject({ status: 'out_for_delivery', last_status_text: 'Out for delivery with the courier' });
    expect(at('PRENOTIFICATION_RECEIVED', wish)).toMatchObject({ current_stage: 'registered' });
    expect(at(wish)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('keeps a parcel at its pickup point, or on its round, through a notice of the delivery hours', () => {
    const at = (...codes: string[]) => {
      const payload = clone();
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      const scan = payload[0]!.events[0]!;
      payload[0]!.events = codes.map((status, index) => ({ ...scan, category: 'IN_DELIVERY', status,
        timestamp: `2026-04-01T10:0${index}:00Z`, localTimestamp: `2026-04-01T12:0${index}:00+02:00` }));
      return parseDhlEcommerceNl(payload, NUMBER);
    };
    const hours = 'NOTIFICATION_OF_TIME_FRAME_HAS_BEEN_SENT';
    expect(at('LOAD_VEHICLE', 'NOT_HOME_NEW_DELIVERY', 'DELIVERED_AT_ACCESSPOINT', hours)).toMatchObject({
      current_stage: 'ready_for_pickup', last_status_text: 'Delivered at DHL ServicePoint', last_update: '2026-04-01T10:03:00Z' });
    expect(at('LOAD_VEHICLE', 'NOTIFICATION_OF_DELIVERY_TIME_HAS_BEEN_SENT')).toMatchObject({ current_stage: 'out_for_delivery' });
    // Before the round it is the parcel on its way, as is a second try after nobody was home.
    for (const before of ['ARRIVED_AT_INBOUND_GATEWAY', 'NOT_HOME_NEW_DELIVERY', 'PRENOTIFICATION_RECEIVED']) {
      expect(at(before, hours), before).toMatchObject({ current_stage: 'in_transit' });
    }
  });

  it("leaves out the sender's data the gateway files after its first scans", () => {
    const at = (...codes: string[]) => {
      const payload = clone();
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      const scan = payload[0]!.events[0]!;
      payload[0]!.events = codes.map((status, index) => ({ ...scan, category: 'DATA_RECEIVED', status,
        timestamp: `2026-04-01T10:0${index}:00Z`, localTimestamp: `2026-04-01T12:0${index}:00+02:00` }));
      return parseDhlEcommerceNl(payload, NUMBER);
    };
    const late = at('PARCEL_SORTED_AT_HUB', 'PRENOTIFICATION_RECEIVED');
    expect(late).toMatchObject({ current_stage: 'in_transit', last_update: '2026-04-01T10:00:00Z' });
    expect(late.events!.map((event) => event.provider_code)).toEqual(['PARCEL_SORTED_AT_HUB']);
    // Before any scan it is the parcel announced, however often the gateway says so.
    expect(at('LEG_CREATED', 'PRENOTIFICATION_RECEIVED', 'DATA_RECEIVED_WITH_PREFIX_LABEL', 'PARCEL_SORTED_AT_HUB').events!.map((event) => event.stage))
      .toEqual(['in_transit', 'registered', 'registered', 'registered']);
  });

  it('reads the scans after a parcel was sent back as the way back, until it is with its sender', () => {
    const at = (...codes: string[]) => {
      const payload = clone();
      const scan = payload[0]!.events[9]!;
      payload[0]!.events = payload[0]!.events.slice(0, 10);
      delete (payload[0] as { deliveredAt?: string }).deliveredAt;
      codes.forEach((status, index) => payload[0]!.events.push({ category: 'IN_DELIVERY', leg: scan.leg, type: scan.type,
        status, timestamp: `2026-04-1${index}T10:00:00Z`, localTimestamp: `2026-04-1${index}T12:00:00+02:00` }));
      return parseDhlEcommerceNl(payload, NUMBER);
    };
    const uncollected = ['STORAGE_PERIOD_ENDED_AT_PARCELSHOP', 'PARCEL_PICKED_UP_AT_PARCELSHOP', 'PARCEL_RETURNED_FROM_ROUTE',
      'PARCEL_RELABELED_FOR_RETURN_TO_SHIPPER', 'PARCEL_READY_FOR_RETURN_TO_HUB'];
    const back = at(...uncollected);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null,
      last_status_text: 'Ready to send to the sorting center' });
    expect(back.events!.slice(0, 6).map((event) => [event.stage, event.provider_leg])).toEqual([
      ...uncollected.map(() => ['exception', 'return']), ['ready_for_pickup', undefined]]);
    // The hub the returns pass through is not the sender yet.
    expect(at(...uncollected, 'PARCEL_SCANNED_AT_RETURN_HUB')).toMatchObject({ current_stage: 'exception' });
    expect(at('PARCEL_SCANNED_AT_RETURN_HUB').events![0]).toMatchObject({ stage: 'exception', provider_leg: 'return' });
    expect(at(...uncollected, 'PARCEL_SCANNED_AT_RETURN_HUB', 'RETURN_DELIVERED_AT_SHIPPER_CALCULATED')).toMatchObject({ current_stage: 'returned' });
    // Collected at the last moment, it is with its recipient after all.
    expect(at('STORAGE_PERIOD_ENDED_AT_PARCELSHOP', 'COLLECTED_AT_PARCELSHOP')).toMatchObject({ current_stage: 'delivered' });
    // The courier bringing back an undelivered parcel or one a sender dropped off has not turned it round.
    expect(at('PARCEL_RETURNED_FROM_ROUTE')).toMatchObject({ current_stage: 'in_transit' });
  });

  it('follows a relabelled parcel under its return label, until its sender has it', () => {
    const scan = (status: string, timestamp: string, category = 'UNDERWAY') => ({ category, leg: { network: 'ECOMMERCE' }, type: 'PIECE_EVENT',
      status, timestamp, localTimestamp: timestamp });
    const label = { barcode: 'JVGLR099999999000000000', barcodes: ['JVGLR099999999000000000'], type: 'RETOUR', isReturn: true, created: '2026-04-12T18:30:00Z' };
    const way = [
      scan('DATA_RECEIVED_WITH_PREFIX_LABEL', '2026-04-12T18:30:00Z', 'DATA_RECEIVED'), scan('PARCEL_SORTED_AT_HUB', '2026-04-14T13:00:00Z'),
      { ...scan('OUT_FOR_DELIVERY', '2026-04-15T07:00:00Z', 'IN_DELIVERY'), plannedDeliveryTimeframe: '2026-04-15T08:00:00+02:00/2026-04-15T17:00:00+02:00' },
      scan('DELIVERED', '2026-04-15T08:30:00Z', 'DELIVERED')];
    let relabelled = '2026-04-12T18:30:00.250Z';
    const read = (scans = way, changed: Record<string, unknown> = {}, ...others: Record<string, unknown>[]) => {
      const payload: Record<string, unknown>[] = clone();
      delete payload[0]!.deliveredAt;
      payload[0]!.events = [...clone()[0]!.events.slice(0, 10), scan('STORAGE_PERIOD_ENDED_AT_PARCELSHOP', '2026-04-10T21:00:00Z', 'PROBLEM'),
        scan('PARCEL_RELABELED_FOR_RETURN_TO_SHIPPER', relabelled, 'PROBLEM'), scan('PARCEL_READY_FOR_RETURN_TO_HUB', '2026-04-12T18:45:00Z')];
      return normalizeCarrierResult(parseDhlEcommerceNl([...payload, { ...label, ...changed, events: scans }, ...others], NUMBER));
    };
    const returned = read();
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Delivered', last_update: '2026-04-15T08:30:00Z', expected_delivery: null });
    expect(returned).not.toHaveProperty('delivered_at');
    // The label's announcement is no scan, and the parcel's own scan after the relabelling keeps its place.
    expect(returned.events!.slice(0, 5).map((event) => [event.provider_code, event.stage, event.provider_leg])).toEqual([
      ['DELIVERED', 'returned', 'return'], ['OUT_FOR_DELIVERY', 'exception', 'return'], ['PARCEL_SORTED_AT_HUB', 'exception', 'return'],
      ['PARCEL_READY_FOR_RETURN_TO_HUB', 'exception', 'return'], ['PARCEL_RELABELED_FOR_RETURN_TO_SHIPPER', 'exception', 'return']]);
    expect(read(way.slice(0, 3))).toMatchObject({ current_stage: 'exception', last_status_text: 'Out for delivery with the courier', expected_delivery: null });
    expect(read(way.slice(0, 1))).toMatchObject({ current_stage: 'exception', last_status_text: 'Ready to send to the sorting center' });
    // Another parcel: created at another second, no return, or one of two.
    const alone = { current_stage: 'exception', last_status_text: 'Ready to send to the sorting center' };
    for (const changed of [{ created: '2026-04-12T18:30:01Z' }, { created: undefined }, { type: 'SHIPMENT' }, { isReturn: false }]) {
      expect(read(way, changed), JSON.stringify(changed)).toMatchObject(alone);
    }
    expect(read(way, {}, { ...label, events: way })).toMatchObject(alone);
    relabelled = '';
    expect(read(way, { created: undefined })).toMatchObject(alone);
  });

  it('knows the codes that send a parcel back by their wording', () => {
    const starts = statuses.entries.filter((entry) => startsReturn(entry.code)).map((entry) => entry.code);
    expect(starts).toEqual(expect.arrayContaining(['REFUSED_RETURN', 'ADDRESS_UNKNOWN', 'STORAGE_PERIOD_ENDED_AT_PARCELSTATION',
      'INTERVENTION_REQUEST_CANCEL_INTERVENTION', 'RECEIVER_RETURN', 'NOT_HOME_RETURN_TO_SHIPPER']));
    for (const code of ['REFUSED_RETURN_TO_DD', 'RETURN_ORDER_CANCELLED', 'SPONTANEOUS_RETURN', 'PARCEL_SCANNED_FOR_RETURN_TO_HUB',
      'RETURNED_TO_SHIPPER']) expect(starts, code).not.toContain(code);
  });

  it('drops a scan the feed repeats and files an unknown code under its category', () => {
    const payload = clone();
    payload[0]!.events.splice(4, 0, structuredClone(payload[0]!.events[3]!));
    payload[0]!.events[1]!.status = 'SOME_NEW_CODE';
    const result = parseDhlEcommerceNl(payload, NUMBER);
    expect(result.events).toHaveLength(11);
    expect(result.events?.at(-2)).toMatchObject({ provider_code: 'SOME_NEW_CODE', description: 'Some new code', stage: 'registered' });
    expect(dhlEcommerceNlStatus('SOME_NEW_CODE', 'SOMETHING_ELSE')).toEqual({ description: 'Some new code' });
  });

  it('requires the answer to name the requested parcel', () => {
    const wrong = clone();
    wrong[0]!.barcode = 'JVGL09999999000000000001';
    wrong[0]!.barcodes = ['JVGL09999999000000000001'];
    expect(() => parseDhlEcommerceNl(wrong, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDhlEcommerceNl([...clone(), ...clone()], NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDhlEcommerceNl({}, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const empty = clone();
    empty[0]!.events = [];
    expect(() => parseDhlEcommerceNl(empty, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads absence only from the gateway\'s own sentence', () => {
    expect(() => parseDhlEcommerceNlNotFound(MISSING)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDhlEcommerceNlNotFound('<html>Not Found</html>')).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('accepts the Benelux label families only', () => {
    expect(normalizeDhlEcommerceNlNumber('jvgl 0999 9999 0000 0000 0000')).toBe(NUMBER);
    expect(normalizeDhlEcommerceNlNumber('3SABCD012345678')).toBe('3SABCD012345678');
    expect(normalizeDhlEcommerceNlNumber('JJD9999999980')).toBe('JJD9999999980');
    expect(normalizeDhlEcommerceNlNumber('mdp0abc0000')).toBe('MDP0ABC0000');
    expect(() => normalizeDhlEcommerceNlNumber('MDP0ABC00000')).toThrow(InvalidInputError);
    expect(normalizeDhlEcommerceNlNumber('00 0123456 0000000001 2')).toBe('00012345600000000012');
    expect(() => normalizeDhlEcommerceNlNumber('00012345600000000013')).toThrow(InvalidInputError);
    // DHL Paket's own SSCCs stay with DHL Paket; a manufacturer's prefix among or below them is a shipper's.
    expect(() => normalizeDhlEcommerceNlNumber('00340434160000000001')).toThrow(InvalidInputError);
    expect(() => normalizeDhlEcommerceNlNumber('00340433830000000004')).toThrow(InvalidInputError);
    expect(normalizeDhlEcommerceNlNumber('00340433660000000007')).toBe('00340433660000000007');
    expect(normalizeDhlEcommerceNlNumber('00340433820000000005')).toBe('00340433820000000005');
    expect(normalizeDhlEcommerceNlNumber('00340435330000000007')).toBe('00340435330000000007');
    expect(() => normalizeDhlEcommerceNlNumber('1234567890')).toThrow(InvalidInputError);
    // DHL Paket's international parcels, which this network delivers in the Netherlands.
    expect(normalizeDhlEcommerceNlNumber('cx 123 456 785 de')).toBe('CX123456785DE');
    for (const other of ['CX12345678DE', 'CX123456785NL', 'RX123456785DE', 'C1123456785DE']) {
      expect(() => normalizeDhlEcommerceNlNumber(other), other).toThrow(InvalidInputError);
    }
  });

  it('gives every recorded code a wording and a known stage', () => {
    expect(statuses.entries.length).toBeGreaterThan(300);
    for (const entry of statuses.entries) {
      expect(STAGES).toContain(entry.stage);
      expect(dhlEcommerceNlStatus(entry.code, 'UNKNOWN')).toEqual({ description: entry.wording, stage: entry.stage });
    }
  });
});

describe('DHL eCommerce Netherlands adapter', () => {
  const upTo = (count: number) => {
    const payload = clone();
    payload[0]!.events = payload[0]!.events.slice(0, count);
    if (count < 11) delete (payload[0] as { deliveredAt?: string }).deliveredAt;
    return payload;
  };
  // What the tracking page is told of a key without a postcode, and of one that ends in it.
  const ALONE = { barcode: NUMBER, barcodes: [NUMBER], isReturn: false, dimensions: [27, 22, 6.5], weight: 0.15, lastKnownDestination: null, view: {} };
  const POINT = { type: 'PARCEL_SHOP', name: 'Kiosk Example', closurePeriods: [], openingTimes: [{ weekDay: 1, timeFrom: '08:00', timeTo: '12:00' },
    { weekDay: 1, timeFrom: '13:00', timeTo: '18:00' }, { weekDay: 6, timeFrom: '09:00', timeTo: '17:00' }],
    address: { countryCode: 'NL', postalCode: '0000AB', street: 'Voorbeeldstraat', houseNumber: '1', addition: 'A', city: 'Voorbeeldstad' } };
  const VIEW = { shipper: { name: 'Example Webshop B.V.' },
    receiver: { name: 'Ann Example', address: { countryCode: 'NL', postalCode: '0000AA', street: 'Voorbeeldlaan', houseNumber: '2', city: 'Voorbeeldstad' } } };
  const OPENED = { ...ALONE, view: VIEW };
  const UNKNOWN = () => Response.json({ key: 'ParcelNotFoundInDatabase', message: 'Could not find parcel in the database' }, { status: 404 });
  /** The gateway's history of `count` scans, the page's answer to a key, and the gateway's to one with a postcode. */
  const service = (count: number, page: (key: string | null) => Response | Promise<Response>,
    gateway: () => Response | Promise<Response> = () => new Response('', { status: 429 })) => {
    const asked: string[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      const { origin, pathname, searchParams } = new URL(String(url));
      expect(init?.signal).toBeDefined();
      if (origin + pathname === 'https://api-gw.dhlparcel.nl/track-trace') {
        if (searchParams.get('key') === NUMBER) return Response.json(upTo(count));
        asked.push(`gateway ${searchParams.get('key')}`);
        return gateway();
      }
      expect(origin + pathname).toBe('https://my.dhlecommerce.nl/receiver-parcel-api/track-trace');
      expect(searchParams.get('role')).toBe('consumer-receiver');
      asked.push(searchParams.get('key')!);
      return page(searchParams.get('key'));
    };
    return { asked, track: async (postcode?: string) => normalizeCarrierResult(await adapter(environment(fetcher))
      .track({ number: NUMBER, ...(postcode === undefined ? {} : { postcode }) })) };
  };

  it('adds the weight and size the tracking page shows without a postcode, once DHL has the parcel', async () => {
    const received = service(4, () => Response.json([ALONE]));
    expect(await received.track()).toMatchObject({ status: 'in_transit', weight_kg: 0.15, dimensions_text: '27 × 22 × 6.5 cm' });
    expect(received.asked).toEqual([NUMBER]);
    const announced = service(2, () => Response.json([ALONE]));
    expect(await announced.track('AB')).not.toHaveProperty('weight_kg');
    expect(announced.asked).toEqual([]);
  });

  it('names the point, the sender and the recipient when it is given the delivery postcode', async () => {
    for (const [count, stage] of [[10, 'ready_for_pickup'], [11, 'delivered']] as const) {
      const page = service(count, () => Response.json([{ ...OPENED, lastKnownDestination: POINT }]));
      const result = await page.track('0000 aa');
      expect(page.asked).toEqual([`${NUMBER}+0000AA`]);
      expect(result).toMatchObject({ current_stage: stage, pickup_point: 'Kiosk Example\nVoorbeeldstraat 1 A\n0000AB Voorbeeldstad', weight_kg: 0.15,
        sender_name: 'Example Webshop B.V.', receiver_name: 'Ann Example', receiver_address: 'Voorbeeldlaan 2\n0000AA Voorbeeldstad' });
      expect(result.events).toHaveLength(count);
      expect(result.pickup_hours).toEqual(count === 10 ? { time_zone: 'Europe/Amsterdam', read_at: expect.any(String),
        week: [[['08:00', '12:00'], ['13:00', '18:00']], null, null, null, null, [['09:00', '17:00']], null] } : undefined);
      for (const own of ['Ann Example', 'Voorbeeldlaan']) expect(viewerText(result)).not.toContain(own);
    }
  });

  it('keeps the history when the page answers nothing it can read', async () => {
    for (const answer of [() => new Response('Not Found', { status: 404 }), () => Response.json({ key: 'Other' }, { status: 404 }), () => new Response('', { status: 406 }),
      () => new Response('', { status: 429 }), () => new Response('<html>'), () => Promise.reject(new TypeError('network')), () => Response.json([]),
      () => Response.json([{ ...OPENED, barcode: 'JVGL09999999000000000001', barcodes: null }])]) {
      const page = service(10, answer);
      const result = await page.track('0000AA');
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
      for (const field of ['pickup_point', 'weight_kg', 'receiver_name', 'dpd_postcode_verified']) expect(result).not.toHaveProperty(field);
      expect(page.asked).toEqual([`${NUMBER}+0000AA`, `gateway ${NUMBER}+0000AA`]);
    }
  });

  it('takes the point from the gateway when the page tells nothing of the parcel', async () => {
    const named = (field = 'lastKnownDestination') => () => Response.json([{ ...upTo(10)[0], [field]: POINT }]);
    for (const [page, gateway] of [[UNKNOWN, named()], [() => new Response('', { status: 503 }), named('destination')]] as const) {
      const result = await service(10, page, gateway).track('0000AA');
      expect(result).toMatchObject({ pickup_point: 'Kiosk Example\nVoorbeeldstraat 1 A\n0000AB Voorbeeldstad', pickup_hours: { time_zone: 'Europe/Amsterdam' } });
      expect(result).not.toHaveProperty('dpd_postcode_verified');
    }
    const travels = service(6, UNKNOWN, named());
    expect(await travels.track('0000AA')).not.toHaveProperty('pickup_point');
    expect(travels.asked).toEqual([`${NUMBER}+0000AA`, NUMBER]);
  });

  it('says that a postcode is not the parcel\'s when the page knows the number alone', async () => {
    const page = service(10, (key) => key === NUMBER ? Response.json([ALONE]) : UNKNOWN());
    const result = await page.track('0000AA');
    expect(page.asked).toEqual([`${NUMBER}+0000AA`, NUMBER]);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', dpd_postcode_verified: false, weight_kg: 0.15 });
    expect(result.events).toHaveLength(10);
    expect(result).not.toHaveProperty('pickup_point');
  });

  it('says nothing of a postcode for a parcel the page does not hold, or not yet, unless the gateway refuses it', async () => {
    for (const count of [2, 6, 10]) expect(await service(count, UNKNOWN).track('0000AA'), String(count)).not.toHaveProperty('dpd_postcode_verified');
    const announced = service(2, (key) => key === NUMBER ? Response.json([ALONE]) : UNKNOWN());
    expect(await announced.track('0000AA')).not.toHaveProperty('dpd_postcode_verified');
    expect(announced.asked).toEqual([`${NUMBER}+0000AA`]);
    expect(await service(10, UNKNOWN, () => new Response(MISSING, { status: 404 })).track('0000AA')).toMatchObject({ dpd_postcode_verified: false });
  });

  describe('details', () => {
    const at = (count: number) => parseDhlEcommerceNl(upTo(count), NUMBER);
    const read = (count: number, more: object) => parseDhlEcommerceNlDetails([{ ...OPENED, ...more }], NUMBER, at(count));

    it('reads the point of the parcel asked for, a locker included, and never an address without a name', () => {
      const point = (more: object, count = 10) => read(count, { lastKnownDestination: { ...POINT, ...more } }).pickup_point;
      expect(point({ type: 'PARCEL_STATION', name: 'Pakketautomaat Example' })).toMatch(/^Pakketautomaat Example\n/);
      expect(point({ name: '' })).toBeUndefined();
      for (const type of ['ADDRESS', 'NEIGHBOUR', 'TERMINAL', 'RETURN', 'AGREED_PLACE']) expect(point({ type })).toBeUndefined();
      // On its way there it doesn't wait yet.
      expect(point({}, 6)).toBeUndefined();
      expect(() => parseDhlEcommerceNlDetails([{ ...OPENED, barcode: 'JVGL09999999000000000001', barcodes: [] }], NUMBER, at(10))).toThrow('one matching shipment');
    });

    it('gives no hours of a point that lists days it is closed on', () => {
      const hours = (closurePeriods: unknown) => read(10, { lastKnownDestination: { ...POINT, closurePeriods } }).pickup_hours;
      for (const none of [undefined, null, []]) expect(hours(none)).toBeDefined();
      for (const closed of [[{ fromDate: '2026-04-06', toDate: '2026-04-06' }], ['x'], {}, 'x']) expect(hours(closed)).toBeUndefined();
    });

    it('tells who signed for a delivered parcel, and the code while it waits', () => {
      const view = { ...VIEW, mainProofOfDelivery: { signedBy: 'Bo Example' }, servicePointPickupCode: 'EX4MPL' };
      expect(read(11, { view })).toMatchObject({ signed_by: 'Bo Example' });
      expect(read(11, { view })).not.toHaveProperty('pickup_code');
      expect(read(10, { view })).toMatchObject({ pickup_code: 'EX4MPL' });
      expect(read(10, { view })).not.toHaveProperty('signed_by');
      const shared = viewerText(normalizeCarrierResult({ ...at(11), ...read(11, { view }) })) + viewerText(normalizeCarrierResult({ ...at(10), ...read(10, { view }) }));
      for (const own of ['Bo Example', 'EX4MPL']) expect(shared).not.toContain(own);
    });

    it('leaves out the parties of a return label and whatever is not filled in', () => {
      for (const field of ['sender_name', 'receiver_name', 'receiver_address']) expect(read(4, { isReturn: true })).not.toHaveProperty(field);
      for (const empty of [undefined, null, 0, [], {}, [null], '-']) {
        expect(read(10, { weight: empty === 0 ? 0 : [empty], dimensions: empty, lastKnownDestination: empty, view: empty })).toEqual({});
        expect(read(10, { weight: null, dimensions: [empty, 1, 2], lastKnownDestination: { ...POINT, address: empty, openingTimes: empty },
          view: { shipper: empty, receiver: { name: empty === '-' ? '' : empty, address: empty }, mainProofOfDelivery: empty, servicePointPickupCode: null } }))
          .toEqual({ pickup_point: 'Kiosk Example' });
      }
    });
  });

  it('recognizes a known parcel, an absent one, and leaves other errors inconclusive', async () => {
    const known = adapter(environment(async () => Response.json(clone())));
    await expect(known.recognize?.(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-04-03T10:42:00.269Z', finished: true });
    const unknown = adapter(environment(async () => new Response(MISSING, { status: 404 })));
    await expect(unknown.recognize?.(NUMBER)).resolves.toEqual({ known: false });
    await expect(unknown.recognize?.('00340434160000000001')).resolves.toEqual({ known: false });
    const generic = adapter(environment(async () => new Response('Not Found', { status: 404 })));
    await expect(generic.recognize?.(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const limited = adapter(environment(async () => new Response('', { status: 429 })));
    await expect(limited.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
