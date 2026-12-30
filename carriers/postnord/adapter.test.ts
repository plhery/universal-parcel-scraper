import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, PostnordTracker } from './adapter.js';
import { normalizePostnordNumber, parsePostnord } from './parser.js';
import { classifyPostnordStatus } from './status.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError } from '../../core/errors/index.js';

const NUMBER = '00573099999999999981';
const OTHER_NUMBER = '00573000000000000002';
// Synthetic 17-digit consignment ids (GSIN) with valid GS1 check digits.
const CONSIGNMENT = '73099999999999991';
const OTHER_CONSIGNMENT = '73000000000000011';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const payload = () => structuredClone(fixture);

describe('PostNord direct tracking', () => {
  it('uses item summary status and excludes confirmed administrative notices from shipment history', () => {
    const result = parsePostnord(payload(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-04T12:00:00Z',
      delivered_at: '2026-01-04T12:00:00Z', expected_delivery: null, weight_kg: 1.5, dimensions_text: '40 × 30 × 20 cm',
      sender_name: 'Example Shop AB', destination_country: 'SE', pickup_point: 'Example Service Point', service_name: 'Parcel',
      receiver_name: 'Jane Example', receiver_address: 'Example Street 1\n99999' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'registered']);
    expect(JSON.stringify(result.events)).not.toContain('text message');
    const waiting = payload(); waiting.items[0].events.splice(4, 1);
    waiting.items[0].status = { code: 'AVAILABLE_FOR_DELIVERY', header: 'The shipment item has been delivered to a service point' };
    const declared = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    expect(declared.capabilities).toEqual(['history', 'location', 'delivered_at', 'weight', 'dimensions', 'sender_name', 'pickup_point', 'pickup_deadline',
      'service_name', 'eta']);
    expect(parsePostnord(waiting, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: 'Example Service Point' });
    expect(parsePostnord(waiting, NUMBER)).not.toHaveProperty('delivered_at');
  });

  it('gives the waiting parcel its service point record and keeps the point once collected there', () => {
    const ready = () => JSON.parse(readFileSync(new URL('./fixtures/ready-for-pickup.json', import.meta.url), 'utf8'));
    const waiting = parsePostnord(ready(), NUMBER);
    expect(waiting).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup',
      pickup_point: 'Example Service Point\nExample Square 1\n111 11 Example Town', pickup_deadline: '2026-01-20',
      receiver_name: 'Jane Example', receiver_address: 'Example Street 1\n99999 Example City' });
    // The scans themselves are unchanged by the record.
    expect(waiting.events?.[0]).toMatchObject({ location: 'Example Service Point', description: 'The shipment item has been delivered to a service point.' });
    const partial = ready(); delete partial.servicePoint.address.street;
    expect(parsePostnord(partial, NUMBER).pickup_point).toBe('Example Service Point');
    const noTown = ready(); noTown.servicePoint.address.city = ' ';
    expect(parsePostnord(noTown, NUMBER).pickup_point).toBe('Example Service Point');
    const noPostcode = ready(); delete noPostcode.servicePoint.address.postalCode;
    expect(parsePostnord(noPostcode, NUMBER).pickup_point).toBe('Example Service Point\nExample Square 1\nExample Town');
    for (const record of [undefined, null, 'Example Service Point', { address: ready().servicePoint.address }]) {
      const value = ready(); value.servicePoint = record;
      expect(parsePostnord(value, NUMBER).pickup_point).toBe('Example Service Point');
    }
    // A parcel in transit shows no point, whatever the record says.
    const moving = ready(); moving.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
    expect(parsePostnord(moving, NUMBER)).not.toHaveProperty('pickup_point');

    const delivered = (scan: Record<string, unknown>) => {
      const value = ready(); value.items[0].status = { code: 'DELIVERED', header: 'The shipment item has been delivered to the recipient' };
      value.items[0].events.push({ eventDescription: 'The shipment item has been delivered.', eventTime: '2026-01-05T12:00:00.000Z',
        status: 'DELIVERED', location: { countryCode: 'SE', locationType: 'SERVICE_POINT', name: 'Example Service Point' }, ...scan });
      return value;
    };
    expect(parsePostnord(delivered({}), NUMBER)).toMatchObject({ status: 'delivered', pickup_point: 'Example Service Point\nExample Square 1\n111 11 Example Town' });
    const dropped = delivered({}); delete dropped.servicePoint;
    expect(parsePostnord(dropped, NUMBER).pickup_point).toBe('Example Service Point');
    // Delivered somewhere else, or taken back out for delivery first: no pickup point.
    for (const value of [
      delivered({ location: { countryCode: 'SE', locationType: 'DEPOT', name: 'Example Terminal' } }),
      delivered({ location: { countryCode: 'SE' } }),
    ]) expect(parsePostnord(value, NUMBER)).not.toHaveProperty('pickup_point');
    const redelivered = delivered({});
    redelivered.items[0].events.splice(4, 0, { ...redelivered.items[0].events[1], eventTime: '2026-01-05T08:00:00.000Z' });
    expect(parsePostnord(redelivered, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it("reads the service point's week while the parcel waits there", () => {
    const readAt = new Date('2026-01-05T09:00:00Z');
    const ready = (openingHours: unknown) => {
      const value = JSON.parse(readFileSync(new URL('./fixtures/ready-for-pickup.json', import.meta.url), 'utf8'));
      value.servicePoint.openingHours = openingHours;
      return value;
    };
    const week = [
      { day: 'Monday', open: true, current: true, spans: [{ openTime: '08:00', closeTime: '12:00' }, { openTime: '13:00', closeTime: '21:00' }] },
      { day: 'Saturday', open: true, current: false, spans: [{ openTime: '10:00', closeTime: '16:00' }] },
      { day: 'Sunday', open: false, current: false, spans: [] },
    ];
    const hours = (value: unknown) => normalizeCarrierResult(parsePostnord(value, NUMBER, readAt)).pickup_hours;
    expect(hours(ready(week))).toEqual({ time_zone: 'Europe/Stockholm', read_at: '2026-01-05T09:00:00Z',
      week: [[['08:00', '12:00'], ['13:00', '21:00']], null, null, null, null, [['10:00', '16:00']], []] });
    for (const none of [undefined, null, 'Monday', [], [null], [{ day: 1, open: true, spans: {} }], [week[2]],
      [{ day: 'Monday', open: true, spans: [{ openTime: null, closeTime: 21 }] }]]) expect(hours(ready(none))).toBeUndefined();
    const collected = ready(week); collected.items[0].status = { code: 'DELIVERED', header: 'The shipment item has been delivered to the recipient' };
    expect(hours(collected)).toBeUndefined();
  });

  it('reads the signature the sender booked', () => {
    const booked = (additionalServices: unknown) => parsePostnord({ ...payload(), additionalServices }, NUMBER).signature_required;
    expect(booked([{ name: 'Notification by SMS' }, { name: 'Signature Assurance' }])).toBe(true);
    for (const none of [undefined, null, 'Signature Assurance', [], [null], [{ name: 1 }], [{ name: 'Attended' }]]) expect(booked(none)).toBeUndefined();
  });

  it('reads a late drop-off as accepted and leaves out a sender or country the portal does not give', () => {
    expect(classifyPostnordStatus('EN_ROUTE', 'The shipment item has been dropped off after latest drop-off time.'))
      .toEqual({ status: 'in_transit', stage: 'accepted' });
    const value = payload(); value.sender = { name: ' ' }; value.receiver.address.countryCode = 'Sweden';
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('sender_name');
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('destination_country');
    delete value.receiver;
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('receiver_name');
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('takes the milestone of the newest scan under EN_ROUTE\'s heading', () => {
    // Live shape: the heading stays the same while the status description names the drop-off.
    const dropped = payload();
    dropped.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation',
      description: 'The shipment item has been dropped off by sender.' };
    dropped.items[0].events = [payload().items[0].events[0],
      { ...payload().items[0].events[1], eventDescription: 'The shipment item has been dropped off by sender.', location: { countryCode: 'PL' } }];
    expect(parsePostnord(dropped, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted',
      last_status_text: 'The shipment item has been dropped off by sender.' });
    // A later scan of the parcel moving moves the summary with it.
    dropped.items[0].events.push({ ...payload().items[0].events[1], eventTime: '2026-01-03T10:00:00.000Z', status: 'OTHER' });
    expect(parsePostnord(dropped, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'The shipment item is under transportation.' });
    // A locker that would not take the item is the missed round, with its own sentence.
    dropped.items[0].events.push({ ...payload().items[0].events[1], eventTime: '2026-01-04T10:00:00.000Z', status: 'EN_ROUTE',
      eventDescription: 'Shipment item could not be delivered via parcel locker.' });
    expect(parsePostnord(dropped, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt',
      last_status_text: 'Shipment item could not be delivered via parcel locker.' });
    // A scan outside EN_ROUTE's milestones leaves the summary to the code.
    const ready = payload(); ready.items[0].events.splice(4, 2);
    ready.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation' };
    expect(parsePostnord(ready, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'The shipment item is under transportation' });
  });

  it("takes the reason of the newest scan under STOPPED's heading", () => {
    const stopped = (eventDescription: string, status = 'STOPPED') => {
      const value = payload();
      value.items[0].events = value.items[0].events.slice(0, 2);
      value.items[0].events.push({ eventDescription, eventTime: '2026-01-09T08:00:00Z', status });
      value.items[0].status = { code: 'STOPPED', header: 'The shipment item has been stopped during transport' };
      return parsePostnord(value, NUMBER);
    };
    const booked = 'The shipment item is being held at a distribution terminal awaiting the booked delivery date or, awaiting an agreement of delivery with the recipient.';
    expect(stopped(booked)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: booked });
    expect(stopped('The shipment item is being customs cleared by us.')).toMatchObject({ current_stage: 'customs' });
    // The import charge asked for after the stop is its reason.
    expect(stopped('Import Charge sent to recipient.', 'OTHER')).toMatchObject({ status: 'in_transit', current_stage: 'customs',
      last_status_text: 'Import Charge sent to recipient.' });
    // No scan of the code or of customs says why: the heading stands.
    expect(stopped('The shipment item is under transportation.', 'OTHER')).toMatchObject({ current_stage: 'exception',
      last_status_text: 'The shipment item has been stopped during transport' });
  });

  it('rejects missing, mismatched, ambiguous and group identities', () => {
    const noShipment = payload(); delete noShipment.shipmentId;
    const wrongSelected = payload(); wrongSelected.actualReturnedId = OTHER_NUMBER;
    const wrongItem = payload(); wrongItem.items[0].itemId = OTHER_NUMBER;
    const duplicate = payload(); duplicate.items.push(duplicate.items[0]);
    const group = payload(); group.items[0].itemId = OTHER_NUMBER; group.actualReturnedId = OTHER_NUMBER;
    for (const value of [null, {}, { ...payload(), items: [] }, { ...payload(), items: [null] }, noShipment, wrongSelected, wrongItem, duplicate, group]) {
      expect(() => parsePostnord(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    // A consignment asked by its id with several parcels names none of them.
    const several = payload(); several.shipmentId = CONSIGNMENT; several.actualReturnedId = CONSIGNMENT;
    several.items.push({ ...payload().items[0], itemId: OTHER_NUMBER });
    expect(() => parsePostnord(several, CONSIGNMENT)).toThrowError(expect.objectContaining({ kind: 'indeterminate', reason: 'several_parcels' }));
    // Another consignment's reply is not this one's.
    const otherConsignment = payload(); otherConsignment.shipmentId = CONSIGNMENT; otherConsignment.actualReturnedId = CONSIGNMENT;
    expect(() => parsePostnord(otherConsignment, OTHER_CONSIGNMENT)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it("reads a parcel of a consignment by its SSCC, and a consignment of one parcel by the consignment's id", () => {
    // Asked by the SSCC, the reply names the consignment's GSIN as its shipment and repeats the SSCC.
    const bySscc = payload(); bySscc.shipmentId = CONSIGNMENT;
    expect(parsePostnord(bySscc, NUMBER)).toMatchObject({ status: 'delivered', events: expect.any(Array), shipment_number: CONSIGNMENT, piece_numbers: [NUMBER] });
    // Asked by the GSIN, the reply repeats it and lists the one parcel under its SSCC.
    const byConsignment = payload(); byConsignment.shipmentId = CONSIGNMENT; byConsignment.actualReturnedId = CONSIGNMENT;
    expect(parsePostnord(byConsignment, CONSIGNMENT)).toEqual({ ...parsePostnord(payload(), NUMBER), shipment_number: CONSIGNMENT, piece_numbers: [NUMBER] });
    // An unrelated item never determines the requested item's summary or history.
    const multiple = payload(); multiple.items.unshift({ ...payload().items[0], itemId: OTHER_NUMBER, status: { code: 'RETURNED' }, events: [] });
    expect(parsePostnord(multiple, NUMBER)).toMatchObject({ status: 'delivered', events: expect.any(Array) });
    expect(parsePostnord(multiple, NUMBER)).not.toHaveProperty('shipment_number');
    multiple.shipmentId = CONSIGNMENT;
    expect(parsePostnord(multiple, NUMBER)).toMatchObject({ shipment_number: CONSIGNMENT, piece_numbers: [OTHER_NUMBER, NUMBER] });
  });

  it('sorts scans by instant while preserving offsets and distinct tied scans', () => {
    const value = payload();
    value.items[0].events[3].eventTime = '2026-01-04T13:01:00+02:00';
    const result = parsePostnord(value, NUMBER);
    expect(result.last_update).toBe('2026-01-04T12:00:00Z');
    expect(result.events?.[1]?.time).toBe('2026-01-04T13:01:00+02:00');
    value.items[0].events.push({ ...value.items[0].events[1], status: 'OTHER', eventDescription: 'The shipment item has been loaded.', eventTime: '2026-01-04T12:00:00Z' });
    value.items[0].events.push(structuredClone(value.items[0].events[4]));
    expect(parsePostnord(value, NUMBER).events).toHaveLength(6);
    expect(parsePostnord(value, NUMBER).events?.slice(0, 2).map((event) => event.provider_code)).toEqual(['OTHER', 'DELIVERED']);
  });

  it('reads a relayed scan without a place on its country\'s wall clock, and the delivering post\'s abroad on Sweden\'s', () => {
    const relayed = (country: string, eventTime: string, status = 'OTHER', eventDescription = 'The shipment item is under transportation.') =>
      ({ eventDescription, eventTime, status, location: { countryCode: country, locationType: 'UNDEF' } });
    const value = payload();
    value.items[0].events = [
      relayed('PL', '2026-10-23T10:23:00.000Z', 'EN_ROUTE', 'The shipment item has been dropped off by sender.'),
      // The same departure, labelled with its instant and with its wall clock.
      relayed('PL', '2026-10-24T02:13:00.000Z'), relayed('PL', '2026-10-24T04:13:00.000Z'),
      relayed('DK', '2026-10-24T09:12:00.000Z'),
      relayed('US', '2026-10-24T21:19:00.000Z'),
      relayed('SE', '2026-10-25T12:35:58.000Z', 'OTHER', 'Import Charge sent to recipient.'),
      relayed('DE', '2026-10-26T12:51:00.000Z'),
    ];
    value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
    const clocks = (result: ReturnType<typeof parsePostnord>) => result.events?.map((event) => event.time ?? `local ${event.local_time}`);
    expect(clocks(parsePostnord(value, NUMBER))).toEqual([
      '2026-10-26T12:51:00+01:00', // to Sweden: Deutsche Post's scan is the origin post's
      '2026-10-25T12:35:58Z', // to the second: PostNord's own instant
      'local 2026-10-24T21:19:00.000', // a country of several clocks
      '2026-10-24T09:12:00+02:00',
      '2026-10-24T02:13:00Z',
      '2026-10-23T10:23:00+02:00',
    ]);
    expect(parsePostnord(value, NUMBER).last_update).toBe('2026-10-26T12:51:00+01:00');
    // Germany's post, delivering there, has its clock taken for Sweden's, which is the same.
    value.receiver.address.countryCode = 'DE';
    expect(clocks(parsePostnord(value, NUMBER))?.[0]).toBe('2026-10-26T12:51:00Z');
    // China's, delivering there, has it taken the same way: 13:51 in China, seven hours before the label.
    value.items[0].events.push(relayed('CN', '2026-10-26T12:51:00.000Z', 'STOPPED', 'The shipment item is being customs cleared by us.'));
    value.receiver.address.countryCode = 'CN';
    expect(clocks(parsePostnord(value, NUMBER))).toContain('2026-10-26T13:51:00+08:00');
    // Nothing tells a foreign post's side without a destination.
    delete value.receiver;
    expect(clocks(parsePostnord(value, NUMBER))?.at(-1)).toBe('2026-10-23T10:23:00Z');
    // A newest scan on a wall clock alone leaves no instant for the update.
    value.receiver = { address: { countryCode: 'SE' } };
    value.items[0].events = [relayed('US', '2026-10-24T21:19:00.000Z'), relayed('SE', '2026-10-23T09:00:00.000Z')];
    expect(parsePostnord(value, NUMBER)).toMatchObject({ last_update: null, events: [{ local_time: '2026-10-24T21:19:00.000' }, { time: '2026-10-23T09:00:00+02:00' }] });
  });

  it("reads a foreign post's scan placed in no country as the sender's wall clock taken for Sweden's", () => {
    const unplaced = (eventTime: string, name?: string) => ({ eventDescription: 'The shipment item is under transportation.', eventTime,
      status: 'EN_ROUTE', location: { countryCode: '999', locationType: 'HUB', ...(name ? { name } : {}) } });
    const times = (number: string, destination = 'DK', name?: string) => {
      const value = payload();
      Object.assign(value, { shipmentId: number, actualReturnedId: number });
      value.items[0].itemId = number;
      value.items[0].events = [unplaced('2026-11-19T15:05:00.000Z', name), unplaced('2026-11-22T05:09:00.000Z'), unplaced('2026-11-23T08:00:12.345Z')];
      value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
      value.receiver.address.countryCode = destination;
      return parsePostnord(value, number).events?.map((event) => event.time);
    };
    // To the millisecond: an instant.
    expect(times('RR000000005UA')).toEqual(['2026-11-23T08:00:12.345Z', '2026-11-22T06:09:00+02:00', '2026-11-19T16:05:00+02:00']);
    // Poland's clock is Sweden's, and a number that names no country leaves the label, as does a named place.
    const labelled = ['2026-11-23T08:00:12.345Z', '2026-11-22T05:09:00Z', '2026-11-19T15:05:00Z'];
    expect(times('RR000000005PL')).toEqual(labelled);
    expect(times(NUMBER)).toEqual(labelled);
    expect(times('RR000000005UA', 'DK', 'SYNTHETIC HUB')?.[2]).toBe('2026-11-19T15:05:00Z');
  });

  it('keeps the stage an item had when PostNord puts it in store', () => {
    const scan = (day: string, status: string, eventDescription: string, name = 'EXAMPLE DEPOT') => ({ eventDescription, status,
      eventTime: `2026-01-${day}:12Z`, location: { name, locationType: 'DEPOT', countryCode: 'SE' } });
    const stored = (day: string) => scan(day, 'STOPPED', 'The shipment item has been stored.');
    const arrived = scan('05T06:10', 'EN_ROUTE', 'The shipment item has arrived at the distribution terminal.');
    const ready = scan('05T14:20', 'AVAILABLE_FOR_DELIVERY', 'The shipment item has been delivered to a service point.', 'EXAMPLE SHOP');
    const read = (code: string, header: string, ...events: object[]) => {
      const value = payload();
      Object.assign(value.items[0], { events, status: { code, header } });
      delete value.servicePoint;
      return parsePostnord(value, NUMBER);
    };
    const halted = 'The shipment item has been stopped during transport';
    // Waiting at its service point: the depot that stores it is not that point.
    const waiting = read('STOPPED', halted, arrived, ready, stored('05T14:40'), stored('06T09:50'));
    expect(waiting).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: 'EXAMPLE SHOP', last_status_text: 'The shipment item has been stored.' });
    expect(waiting.events!.map((event) => [event.stage, event.stage_source])).toEqual([['ready_for_pickup', 'none'], ['ready_for_pickup', 'none'],
      ['ready_for_pickup', undefined], ['in_transit', undefined]]);
    const collected = scan('07T10:00', 'DELIVERED', 'The shipment item has been delivered.', 'EXAMPLE SHOP');
    expect(read('DELIVERED', 'The shipment item has been delivered', arrived, ready, stored('05T14:40'), collected))
      .toMatchObject({ current_stage: 'delivered', pickup_point: 'EXAMPLE SHOP' });
    // At the terminal before its round, and with no scan before it.
    expect(read('STOPPED', halted, arrived, stored('05T07:30'))).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(read('STOPPED', 'The shipment item has been stored.', stored('05T07:30'))).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(classifyPostnordStatus('STOPPED', 'The shipment item has been stored.')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'postnord', providerCode: 'STOPPED', description: 'The shipment item has been stored.' }).kind).toBe('intentional_gap');
  });

  it('leaves out a place that is only the carrier\'s name or "unknown", and keeps the stored row', () => {
    const value = payload();
    const scan = (eventTime: string, name: string) => ({ eventDescription: 'The shipment item is under transportation.', eventTime,
      status: 'EN_ROUTE', location: { countryCode: 'SE', locationType: 'HUB', name } });
    value.items[0].events = [scan('2026-10-23T09:00:01.000Z', 'PostNord'), scan('2026-10-23T10:00:01.000Z', 'Ukendt'),
      scan('2026-10-23T11:00:01.000Z', 'PostNord Example Terminal')];
    delete (value.items[0].events[0].location as { countryCode?: string }).countryCode;
    expect(parsePostnord(value, NUMBER).events?.map((event) => event.location)).toEqual(['PostNord Example Terminal', 'Sweden', undefined]);
    const policy = sameInstantIdentityPolicy('postnord', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', providerCode: 'EN_ROUTE', description: 'The shipment item is under transportation.', location: 'PostNord' };
    expect(policy.matches!({ ...stored, location: '' }, stored)).toBe(true);
    expect(policy.matches!({ ...stored, location: '' }, { ...stored, location: 'Example Terminal' })).toBe(false);
    // Its country came later.
    for (const location of ['', 'PostNord']) expect(policy.matches!({ ...stored, location: 'Sweden' }, { ...stored, location })).toBe(true);
    expect(policy.matches!({ ...stored, location: 'Example Terminal' }, { ...stored, location: '' })).toBe(false);
    expect(policy.matches!({ ...stored, location: 'Sweden' }, { ...stored, location: 'Example Terminal' })).toBe(false);
  });

  it('gives a scan without a place its country, which is no pickup point', () => {
    const value = payload();
    const scan = (day: string, status: string, eventDescription: string, countryCode: string) =>
      ({ eventDescription, status, eventTime: `2026-01-${day}T12:00:01Z`, location: { countryCode, locationType: 'UNDEF' } });
    value.items[0].events = [scan('02', 'EN_ROUTE', 'The shipment item is under transportation.', 'CN'),
      scan('03', 'EN_ROUTE', 'The shipment item has been loaded.', '999'), scan('04', 'EN_ROUTE', 'The shipment item has been loaded.', 'ZZ'),
      scan('05', 'AVAILABLE_FOR_DELIVERY', 'The shipment item has been delivered to a service point.', 'SE')];
    value.items[0].status = { code: 'AVAILABLE_FOR_DELIVERY', header: 'The shipment item has been delivered to a service point' };
    const result = parsePostnord(value, NUMBER);
    expect(result.events?.map((event) => event.location)).toEqual(['Sweden', undefined, undefined, 'China']);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(result).not.toHaveProperty('pickup_point');
  });

  it('reads the estimated day and the last day to collect on the clock of the country of delivery', () => {
    const value = payload();
    value.items[0].events = value.items[0].events.slice(0, 2);
    value.items[0].status = { code: 'ESTIMATED_DELIVERY_DAYS', header: 'Estimated delivery' };
    value.items[0].deliveryInformation = { estimatedTimeOfArrival: '2026-01-05T23:00:00.000Z', daysLeft: 2 };
    expect(parsePostnord(value, NUMBER).expected_delivery).toBe('2026-01-06');
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('unread_estimates');
    value.receiver.address.countryCode = 'FI';
    value.items[0].deliveryInformation.estimatedTimeOfArrival = '2026-07-05T21:00:00.000Z';
    expect(parsePostnord(value, NUMBER).expected_delivery).toBe('2026-07-06');
    // "Estimated delivery today", over EN_ROUTE's heading: the evening hour behind it is not shown, and the newest scan names the stage.
    value.receiver.address.countryCode = 'DK';
    value.items[0].deliveryInformation = { estimatedTimeOfArrival: '2026-01-06T18:30:00.000Z', daysLeft: 0 };
    value.items[0].status = { code: 'DELIVERY_TODAY', header: 'The shipment item is under transportation' };
    const today = parsePostnord(value, NUMBER);
    expect(today).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: '2026-01-06' });
    expect(today).not.toHaveProperty('unread_estimates');
    const round = structuredClone(value);
    round.items[0].events.push(payload().items[0].events[2]);
    expect(parsePostnord(round, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'The delivery of the shipment item is in progress.', expected_delivery: '2026-01-06' });
    value.receiver.address.countryCode = 'FI';
    value.items[0].deliveryInformation = { estimatedTimeOfArrival: '2026-07-05T21:00:00.000Z', daysLeft: 2 };
    // The page leaves the day out under any other state, and a day of another shape is none.
    value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation' };
    expect(parsePostnord(value, NUMBER)).toMatchObject({ expected_delivery: null,
      unread_estimates: ['items[].deliveryInformation.estimatedTimeOfArrival', 'items[].deliveryInformation.daysLeft'] });
    value.items[0].status = { code: 'ESTIMATED_DELIVERY_DAYS', header: 'Estimated delivery' };
    value.items[0].deliveryInformation = { estimatedTimeOfArrival: 'in 2 days' };
    expect(parsePostnord(value, NUMBER)).toMatchObject({ expected_delivery: null, unread_estimates: ['items[].deliveryInformation.estimatedTimeOfArrival'] });

    const waiting = JSON.parse(readFileSync(new URL('./fixtures/ready-for-pickup.json', import.meta.url), 'utf8'));
    waiting.receiver.address.countryCode = 'DK';
    for (const [returnDate, day] of [['2026-01-26T23:00:00.000Z', '2026-01-27'], ['2026-09-07T22:00:00.000Z', '2026-09-08'],
      ['2026-01-20T11:00:00.000Z', '2026-01-20'], ['soon', undefined]]) {
      waiting.items[0].returnDate = returnDate;
      expect(parsePostnord(waiting, NUMBER).pickup_deadline).toBe(day);
    }
  });

  it("reads a letter terminal's scan to the minute on its country's wall clock", () => {
    const scan = (eventTime: string, locationType = 'HUB', name = 'SYNTHETIC BREVTERMINAL', countryCode = 'SE') =>
      ({ eventDescription: 'The shipment item is under transportation.', eventTime, status: 'OTHER', location: { countryCode, locationType, name } });
    const value = payload();
    value.items[0].events = [
      scan('2026-10-27T13:06:00.000Z'), scan('2026-10-27T13:47:00.000Z'),
      scan('2026-10-27T18:22:41.305Z'), // to the millisecond: the terminal's instant
      scan('2026-10-28T09:05:00.000Z', 'SLINGA', 'Synthetic Town'), // a round's scans come to the second
      scan('2026-10-28T10:00:00.000Z', 'HUB', 'SYNTHETIC HUB', 'DE'),
    ];
    value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
    expect(parsePostnord(value, NUMBER).events?.map((event) => event.time)).toEqual([
      '2026-10-28T10:00:00Z', '2026-10-28T09:05:00Z', '2026-10-27T18:22:41.305Z', '2026-10-27T13:47:00+01:00', '2026-10-27T13:06:00+01:00',
    ]);
  });

  it("reads both scans of a letter terminal on its clock, the arrival under OTHER and the departure under EN_ROUTE", () => {
    const scan = (eventTime: string, status: string) => ({ eventDescription: 'The shipment item is under transportation.', eventTime, status,
      location: { countryCode: 'SE', locationType: 'HUB', name: 'SYNTHETIC BREVTERMINAL' } });
    const value = payload();
    value.items[0].events = [scan('2026-11-05T09:20:00.000Z', 'OTHER'), scan('2026-11-05T09:21:00.000Z', 'EN_ROUTE'), scan('2026-11-06T09:21:07.250Z', 'EN_ROUTE')];
    value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
    expect(parsePostnord(value, NUMBER).events?.map((event) => event.time)).toEqual(['2026-11-06T09:21:07.250Z', '2026-11-05T09:21:00+01:00', '2026-11-05T09:20:00+01:00']);
  });

  it("keeps the label of a parcel terminal's scan, whose clock is Sweden's, and moves a Finnish one's by the hour between them", () => {
    const scan = (eventTime: string, status: string, name: string, countryCode: string) =>
      ({ eventDescription: 'The shipment item is under transportation.', eventTime, status, location: { countryCode, locationType: 'HUB', name } });
    const value = payload();
    value.items[0].events = [
      scan('2026-11-03T04:37:00.000Z', 'EN_ROUTE', 'SYNTHETIC PAKETTERMINAL', 'SE'), scan('2026-11-03T06:12:00.000Z', 'OTHER', 'SYNTHETIC PAKETTERMINAL', 'SE'),
      scan('2026-11-03T08:23:00.000Z', 'STOPPED', 'UPK SYNTHETIC', 'SE'), scan('2026-11-03T19:41:00.000Z', 'OTHER', 'SYNTHETIC PAKKETERMINAL', 'DK'),
      scan('2026-11-04T05:17:00.000Z', 'OTHER', 'SYNTHETIC HUB', 'FI'),
    ];
    value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
    expect(parsePostnord(value, NUMBER).events?.map((event) => event.time)).toEqual([
      '2026-11-04T06:17:00+02:00', // 04:17 UTC
      '2026-11-03T19:41:00Z', '2026-11-03T08:23:00Z', '2026-11-03T06:12:00Z', '2026-11-03T04:37:00Z',
    ]);
  });

  it("reads a foreign post's step PostNord turned to UTC by Sweden's clock, beside the same step on that post's own", () => {
    const step = (countryCode: string, eventTime: string, status: string, eventDescription: string) =>
      ({ eventDescription, eventTime, status, location: { countryCode, locationType: 'UNDEF' } });
    const [started, dropped, moving] = ['The transport of the shipment item has started.', 'The shipment item has been dropped off by sender.', 'The shipment item is under transportation.'];
    const steps = (country: string) => {
      const value = payload();
      value.receiver.address.countryCode = 'SE';
      value.items[0].events = [
        step(country, '2026-11-03T09:14:00.000Z', 'EN_ROUTE', started), step(country, '2026-11-03T10:14:00.000Z', 'EN_ROUTE', dropped),
        step(country, '2026-11-04T03:26:00.000Z', 'EN_ROUTE', moving), step(country, '2026-11-04T04:26:00.000Z', 'OTHER', moving),
        step('SE', '2026-11-05T12:07:00.000Z', 'EN_ROUTE', 'The shipment item has arrived at the country of destination.'),
      ];
      value.items[0].status = { code: 'EN_ROUTE', header: 'The shipment item is under transportation.' };
      return parsePostnord(value, NUMBER).events?.map((event) => event.time ?? `local ${event.local_time}`);
    };
    // Germany's clock is Sweden's: the label is the instant, and the wall clock's copy agrees with it.
    expect(steps('DE')).toEqual(['2026-11-05T12:07:00Z', '2026-11-04T04:26:00+01:00', '2026-11-04T03:26:00Z', '2026-11-03T10:14:00+01:00', '2026-11-03T09:14:00Z']);
    // Taiwan's is seven hours ahead: both copies say 10:14 and 04:26 in Taipei.
    expect(steps('TW')).toEqual(['2026-11-05T12:07:00Z', '2026-11-04T04:26:00+08:00', '2026-11-04T04:26:00+08:00', '2026-11-03T10:14:00+08:00', '2026-11-03T10:14:00+08:00']);
    // A country of several clocks keeps the wall clock.
    expect(steps('US')?.slice(1)).toEqual(['local 2026-11-04T04:26:00.000', 'local 2026-11-04T04:26:00.000', 'local 2026-11-03T10:14:00.000', 'local 2026-11-03T10:14:00.000']);
  });

  it('removes only confirmed administrative OTHER rows after validation and treats notice-only replies as inconclusive', () => {
    const value = payload();
    value.items[0].events = [
      'Suggested delivery time.',
      'Information to the driver added by the recipient.',
      'A text message notification has been delivered to the recipient.',
      'A text message notification has been sent to the recipient.',
      'A letter notification has been sent to the recipient.',
      'E-mail notification has been sent to the recipient.',
      'Notification sent via APP.',
      'Pick-up at servicepoint, selected by the receiver.',
      'Delivery option made by receiver.',
      'The shipment item will be delivered according to arrangement with the recipient.',
    ].map((eventDescription) => ({ ...payload().items[0].events[5], eventDescription }));
    expect(() => parsePostnord(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    value.items[0].events[0].eventTime = 'invalid';
    expect(() => parsePostnord(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    value.items[0].events = [{ ...payload().items[0].events[5], eventDescription: 'Unfamiliar provider wording' }];
    expect(parsePostnord(value, NUMBER).events).toEqual([expect.objectContaining({ description: 'Unfamiliar provider wording', provider_code: 'OTHER' })]);
    expect(parsePostnord(value, NUMBER).events?.[0]).not.toHaveProperty('stage');
  });

  it('rejects incomplete scans, invalid dates and unknown-offset clocks', () => {
    for (const scan of [null, {}, { ...payload().items[0].events[5], eventDescription: '' },
      { ...payload().items[0].events[5], status: null },
      ...['2026-01-04T12:01:00', '2026-02-30T12:01:00Z', '2026-01-04', '2026-01-04T12:01:00+99:00', ''].map((eventTime) => ({ ...payload().items[0].events[5], eventTime }))]) {
      const value = payload(); value.items[0].events.push(scan);
      expect(() => parsePostnord(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const empty = payload(); empty.items[0].events = [];
    expect(() => parsePostnord(empty, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const noSummary = payload(); delete noSummary.items[0].status;
    expect(() => parsePostnord(noSummary, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const tooMany = payload(); tooMany.items[0].events = Array.from({ length: 501 }, () => payload().items[0].events[0]);
    expect(() => parsePostnord(tooMany, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the scans after a return as the way back, and its delivery as the parcel returned', () => {
    const scan = (day: number, status: string, eventDescription: string) => ({ eventDescription, eventTime: `2026-02-0${day}T08:00:00.000Z`, status,
      location: { countryCode: 'DK', locationType: 'HUB', name: 'EXAMPLE DEPOT' } });
    const way = [scan(1, 'EN_ROUTE', 'The delivery of the shipment item is in progress.'), scan(2, 'RETURNED', 'The shipment item will be returned.'),
      scan(3, 'EN_ROUTE', 'The shipment item is under transportation.'), scan(4, 'EN_ROUTE', 'The delivery of the shipment item is in progress.')];
    const value = payload(); value.items[0].events = way;
    value.items[0].status = { code: 'RETURNED', header: 'The shipment item is being returned to the sender' };
    const going = parsePostnord(value, NUMBER);
    expect(going).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'The shipment item is being returned to the sender' });
    expect(going.events?.map((event) => [event.stage, event.provider_leg])).toEqual([['exception', 'return'], ['exception', 'return'], ['exception', 'return'], ['out_for_delivery', undefined]]);
    way.push(scan(5, 'DELIVERED', 'The shipment item has been delivered.'));
    const back = parsePostnord(value, NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(back.events?.[0]).toMatchObject({ stage: 'returned', provider_leg: 'return' });
    expect(back).not.toHaveProperty('delivered_at');
    // Delivered to the recipient after all: the item's own state says so.
    value.items[0].status = { code: 'DELIVERED', header: 'The shipment item has been delivered to the recipient' };
    expect(parsePostnord(value, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it.each([
    ['AVAILABLE_FOR_DELIVERY', 'The shipment item has been delivered to a service point.', 'in_transit', 'ready_for_pickup'],
    ['DELIVERY_IMPOSSIBLE', 'Delivery was not possible.', 'exception', 'failed_attempt'],
    ['DELIVERY_REFUSED', 'The recipient refused the shipment item.', 'exception', 'exception'],
    ['RETURNED', 'The shipment item is being returned to the sender', 'exception', 'exception'],
    ['CUSTOMS_STOPPED_VAT', 'Stopped', 'exception', 'customs'],
    ['EN_ROUTE', 'The delivery of the shipment item is in progress.', 'out_for_delivery', 'out_for_delivery'],
    ['OTHER', 'The shipment item has been loaded.', 'in_transit', 'in_transit'],
    ['EN_ROUTE', 'The shipment item has been dropped off by sender.', 'in_transit', 'accepted'],
    ['EN_ROUTE', 'The shipment item has been picked-up for transportation.', 'in_transit', 'accepted'],
    ['EN_ROUTE', 'Shipment item could not be delivered via parcel locker.', 'exception', 'failed_attempt'],
    ['OTHER', 'Parcel can be picked up in a parcel locker at the service point.', 'in_transit', 'ready_for_pickup'],
    ['EN_ROUTE', 'Customs VAT has been paid.', 'in_transit', 'customs'],
    ['OTHER', 'Import Charge sent to recipient.', 'in_transit', 'customs'],
    ['STOPPED', 'The shipment item is being customs cleared by us.', 'in_transit', 'customs'],
    ['STOPPED', 'Shipment item undergoing clearance process', 'in_transit', 'customs'],
    ['STOPPED', 'The shipment item is being held at a distribution terminal awaiting the booked delivery date or, awaiting an agreement of delivery with the recipient.', 'in_transit', 'in_transit'],
    ['STOPPED', 'Your parcel is in our international sorting process and will soon be on its way to the recipient.', 'in_transit', 'in_transit'],
    ['EXPECTED_DELAY', 'The address is incomplete.', 'exception', 'exception'],
    ['DELAYED', 'The delivery of the shipment item has been delayed with one workday.', 'in_transit', 'in_transit'],
  ])('maps %s independently from final-delivery wording', (code, description, status, stage) => {
    expect(classifyPostnordStatus(code, description)).toEqual({ status, stage });
    const value = payload(); value.items[0].status = { code, header: description };
    const result = normalizeCarrierResult(parsePostnord(value, NUMBER));
    expect(result).toMatchObject({ status, current_stage: stage });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it.each([
    ['OTHER', 'A text message notification has been delivered to the recipient.'],
    ['OTHER', 'Notification sent via APP.'],
    ['OTHER', 'Suggested delivery time.'],
    ['OTHER', 'Information to the driver added by the recipient.'],
    ['OTHER', 'Delivery option made by receiver.'],
    ['OTHER', 'The shipment item will be delivered according to arrangement with the recipient.'],
    // The recipient's identity checked at the hand-over: a check, not a movement.
    ['OTHER', 'Recipient identified via eID.'],
    ['DELIVERY_TODAY', 'delivery today'],
    ['ESTIMATED_DELIVERY_DAYS', 'Estimated delivery'],
    ['NEW_CODE', 'Delivered'],
  ])('leaves administrative or unproven code %s unmapped', (code, description) => {
    expect(classifyPostnordStatus(code, description)).toBeUndefined();
    const value = payload(); value.items[0].status = { code, header: description };
    const result = parsePostnord(value, NUMBER);
    expect(result.status).toBe('unknown');
    expect(result).not.toHaveProperty('current_stage');
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.last_status_text).toBe(description);
  });

  it('keeps the eID check at the hand-over on the history, as a reviewed gap', () => {
    const value = payload(); value.items[0].status = { code: 'OTHER', header: 'Recipient identified via eID.' };
    expect(parsePostnord(value, NUMBER).last_status_text).toBe('Recipient identified via eID.');
    expect(statusMapAnswer({ carrier: 'postnord', providerCode: 'OTHER', description: 'Recipient identified via eID.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });

  it('excludes private fields, bounds history and keeps only unambiguous supported measurements', () => {
    const value = payload(); value.items[0].events[0].eventDescription = 'x'.repeat(600);
    expect(JSON.stringify(parsePostnord(value, NUMBER))).not.toMatch(/Private|references|senderReference|deliveryInformation/);
    expect(parsePostnord(value, NUMBER).events?.at(-1)?.description).toHaveLength(500);
    value.items[0].measurements[3] = { name: 'weight', unit: 'kg', value: 2.5 };
    expect(parsePostnord(value, NUMBER).weight_kg).toBe(2.5);
    for (const measurement of [{ name: 'weight', unit: 'g', value: 0 }, { name: 'weight', unit: 'lb', value: 1 }, { name: 'weight', unit: 'kg', value: -1 }]) {
      value.items[0].measurements[3] = measurement;
      expect(parsePostnord(value, NUMBER)).not.toHaveProperty('weight_kg');
    }
    value.items[0].measurements[0].unit = 'mm';
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('dimensions_text');
    value.items[0].measurements.push({ name: 'weight', unit: 'kg', value: 1 }, { name: 'weight', unit: 'g', value: 1000 });
    expect(parsePostnord(value, NUMBER)).not.toHaveProperty('weight_kg');
    value.items[0].events = Array.from({ length: 101 }, (_, index) => ({ ...payload().items[0].events[0], eventTime: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString() }));
    expect(parsePostnord(value, NUMBER).events).toHaveLength(100);
  });

  it('sends the complete official anonymous request and a valid fresh proof bound to its number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('Origin')).toBe('https://tracking.postnord.com');
      expect(headers.get('x-bap-key')).toBe('web-tracking-sc');
      const decoded = Buffer.from(headers.get('X-CustomHeader')!, 'base64');
      expect(decoded.subarray(64, 66).toString()).toBe('--');
      const nonce = decoded.subarray(66).toString();
      expect(nonce).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
      const digest = createHash('sha512').update(NUMBER + nonce).digest();
      expect(decoded.subarray(0, 64)).toEqual(digest);
      expect(digest[0]).toBe(0);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response(JSON.stringify(payload()));
    });
    const tracker = new PostnordTracker({ fetcher });
    await tracker.fetch(NUMBER);
    await tracker.fetch(NUMBER);
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(url.origin + url.pathname).toBe('https://api2.postnord.com/rest/shipment/v1/trackingweb/shipmentInformation');
    expect(Object.fromEntries(url.searchParams)).toEqual({ shipmentId: NUMBER, locale: 'en', timeZone: 'UTC' });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('X-CustomHeader')).not.toBe(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('X-CustomHeader'));
    expect(normalizePostnordNumber('00573 099999999999981')).toBe(NUMBER);
    expect(normalizePostnordNumber('rr 000000005 se')).toBe('RR000000005SE');
    // A made-up DPD parcel number with the check character its label prints, which must match.
    expect(normalizePostnordNumber('0999 0000 0000 05 z')).toBe('09990000000005');
    for (const invalid of ['123', 'RR000000006SE', `${NUMBER}?id=other`, '09990000000005X']) expect(() => normalizePostnordNumber(invalid)).toThrow(InvalidInputError);
  });

  it('reads a DPD parcel asked with the check digit its label prints after it, which PostNord answers by its fourteen digits', () => {
    const dpd = payload(); Object.assign(dpd, { shipmentId: '09990000000001', actualReturnedId: '09990000000001' });
    dpd.items[0].itemId = '09990000000001';
    const asked = '099900000000018';
    expect(parsePostnord(dpd, asked).status).toBe(parsePostnord(payload(), NUMBER).status);
    expect(() => parsePostnord(dpd, '099900000000019')).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('requires the observed negative schema and keeps challenges, throttling and outages distinct', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new PostnordTracker({ fetcher });
    for (const [status, body, kind] of [
      [404, JSON.stringify({ message: 'Shipment was not found.' }), 'not_found'],
      [404, '<h1>Not Found</h1>', 'indeterminate'],
      [404, '{}', 'indeterminate'],
      [410, JSON.stringify({ message: 'Shipment was not found.' }), 'indeterminate'],
      [403, 'Forbidden', 'challenge'],
      [503, 'Unavailable', 'maintenance'],
    ] as const) {
      fetcher.mockResolvedValue(new Response(body, { status }));
      await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
    fetcher.mockResolvedValue(new Response('Too many requests', { status: 429, headers: { 'Retry-After': '600' } }));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 600_000 });
    fetcher.mockResolvedValue(new Response('{}'));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    fetcher.mockResolvedValue(new Response('<h1>Unexpected service page</h1>'));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('recognizes a number through the same lookup, unknown only on the structured negative', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(payload())));
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-01-04T12:00:00.000Z', finished: true });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Shipment was not found.' }), { status: 404 }));
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: false });
    fetcher.mockResolvedValueOnce(new Response('<h1>Not Found</h1>', { status: 404 }));
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    fetcher.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    fetcher.mockClear();
    await expect(instance.recognize!('RR000000006SE')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('honors cancellation before proof generation and during the fetch, and exhausted budgets make no request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new PostnordTracker({ fetcher });
    const cancelled = new AbortController(); cancelled.abort();
    await expect(tracker.fetch(NUMBER, { signal: cancelled.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(tracker.fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    fetcher.mockImplementation(async (_url, init) => {
      controller.abort();
      expect(init?.signal?.aborted).toBe(true);
      throw init?.signal?.reason;
    });
    await expect(tracker.fetch(NUMBER, { signal: controller.signal })).rejects.toMatchObject({ kind: 'transport' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
