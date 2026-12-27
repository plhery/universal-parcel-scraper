import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { PostiTracker, adapter, normalizePostiTrackingNumber, parse } from './adapter.js';
import { postiPlace, sameInstantIdentityPolicy } from './identity.js';
import { postiEventStage, postiStatus, statusMap } from './status.js';

const NUMBER = 'CW123456785FR';
const fixture = (name = 'delivered') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const hit = (value: ReturnType<typeof fixture>) => value.data.consumerSearchShipments.hits[0];
const jwt = (expiry = Date.now() / 1000 + 3600) => `fixture.${Buffer.from(JSON.stringify({ exp: expiry })).toString('base64url')}.unsigned`;
const tokens = () => Response.json({ id_token: jwt(), role_tokens: [{ type: 'anonymous', token: jwt() }] });
afterEach(() => vi.restoreAllMocks());

describe('Posti projection', () => {
  it('binds identity, sorts offset timestamps, and reads the recipient\'s address', () => {
    const data = fixture();
    hit(data).events.reverse();
    const result = parse(data, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', weight_kg: 0.5,
      dimensions_text: '25 × 15 × 10 cm', pickup_point: 'Example pickup point\nExample street 1\n00000 Example city',
      delivered_at: '2026-01-12T13:00:00Z', timezone: 'Europe/Helsinki', receiver_name: 'PRIVATE_NAME', receiver_address: 'PRIVATE_ADDRESS\nPRIVATE_POSTCODE PRIVATE_CITY' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'pending', 'ready_for_pickup', 'in_transit', 'in_transit']);
    expect(viewerText(result)).not.toMatch(/PRIVATE/);
    expect(result.last_update).toBe('2026-01-12T13:00:00Z');
    // A collected parcel's pickup code no longer releases anything.
    expect(result).not.toHaveProperty('pickup_code');
    const capabilities = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities;
    expect(capabilities).toEqual(['history', 'location', 'weight', 'dimensions', 'eta', 'eta_window', 'pickup_point', 'pickup_deadline',
      'delivered_at', 'receiver_name', 'receiver_address', 'pickup_code', 'opening_hours']);
    expect(result.events?.every((event) => event.description && event.time)).toBe(true);
  });

  it('keeps the answer when Posti refuses only the recipient\'s fields, and fails on any other error', () => {
    const data = fixture('ready-for-pickup');
    hit(data).delivery = null;
    hit(data).pickupPoint.pickupDetails = null;
    const refused = { ...data, errors: [
      { errorType: 'Unauthorized', path: ['consumerSearchShipments', 'hits', 0, 'delivery'] },
      { errorType: 'Unauthorized', path: ['consumerSearchShipments', 'hits', 0, 'pickupPoint', 'pickupDetails'] },
    ] };
    const result = parse(refused, NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example parcel locker\nExample street 1\n00000 EXAMPLE CITY' });
    expect(result).not.toHaveProperty('pickup_code');
    expect(result).not.toHaveProperty('receiver_address');
    expect(() => parse({ ...data, errors: [{ message: 'Unavailable', path: ['consumerSearchShipments'] }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps scans of one instant in the carrier\'s order when it lists them oldest first', () => {
    const data = fixture();
    const scan = (eventDescription: string, timestamp: string) => ({ eventDescription, city: 'EXAMPLE CITY', timestamp });
    hit(data).events = [scan('Item is in sorting', '2026-01-11T09:00:00Z'), scan('Item has arrived', '2026-01-12T09:00:00Z'),
      scan('Item is in transport', '2026-01-12T09:00:00Z')];
    expect(parse(data, NUMBER).events?.map((event) => event.description)).toEqual(['Item is in transport', 'Item has arrived', 'Item is in sorting']);
  });

  it('names a site of SmartPosti\'s network abroad by its town and country, or by its country alone', () => {
    const places = ['-LT-Sampleville', '-EE-SmartPosti Estonia', '-LT-LITHUANIA', '-LV-SmartPosti Example Town', '-XX-Sampleville', 'EXAMPLE CITY', 'ULKOMAILLA', 'Skannaus ulkomailla IPS'];
    expect(places.map(postiPlace)).toEqual(['Sampleville, LT', 'Estonia', 'LITHUANIA', 'Example Town, LV', '-XX-Sampleville', 'EXAMPLE CITY', '', '']);
    const data = fixture();
    hit(data).events = [{ eventDescription: 'Item is in sorting', city: '-LT-Sampleville', timestamp: '2026-01-11T09:00:00Z' }];
    expect(parse(data, NUMBER).events?.[0]?.location).toBe('Sampleville, LT');
    // The row stored with the site as Posti writes it is that scan.
    const stored = { time: '2026-01-11T09:00:00Z', stage: 'in_transit', description: 'Item is in sorting', location: '-LT-Sampleville', providerCode: '' };
    const matches = (location: string) => sameInstantIdentityPolicy.matches!({ ...stored, location }, stored);
    expect([matches('Sampleville, LT'), matches('Example Town, LT')]).toEqual([true, false]);
  });

  it('says once a status its explanation repeats', () => {
    const data = fixture();
    hit(data).events = [{ eventDescription: 'Item is in sorting', reasonDescription: 'Item is in sorting.', city: 'EXAMPLE CITY', timestamp: '2026-01-11T09:00:00Z' }];
    expect(parse(data, NUMBER).events?.[0]?.description).toBe('Item is in sorting');
  });

  it('ends the status before its explanation', () => {
    const descriptions = parse(fixture(), NUMBER).events?.map((event) => event.description);
    expect(descriptions).toContain('Item is ready for a pick up. Pickup details are available in the arrival notice.');
    expect(descriptions).toContain('We sent the recipient an email about the item.');
    const abroad = parse(fixture('delivered-abroad'), 'CE123456785FI').events?.map((event) => event.description);
    expect(abroad).toContain('Item delivered to the recipient.');
    expect(abroad).toContain('Item has been registered. The item can be registered several times during delivery.');
  });

  it('names a public pickup point with its address only while the parcel waits there', () => {
    const data = fixture('ready-for-pickup');
    const result = parse(data, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup',
      pickup_point: 'Example parcel locker\nExample street 1\n00000 EXAMPLE CITY', pickup_code: 'PRIVATE_CODE' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(viewerText(result)).not.toContain('PRIVATE_CODE');
    expect(result).not.toHaveProperty('pickup_deadline');
    hit(data).pickupPoint.lastCollectionDate = '2026-01-19';
    expect(parse(data, NUMBER).pickup_deadline).toBe('2026-01-19');
    hit(data).pickupPoint.type = 'POSTI_SERVICE_POINT';
    delete hit(data).pickupPoint.address.postcode;
    expect(parse(data, NUMBER).pickup_point).toBe('Example parcel locker\nExample street 1\nEXAMPLE CITY');
    // A planned point in transit and a point on the way back to the sender are not waiting points.
    for (const main of ['IN_TRANSPORT', 'RETURN_READY_FOR_PICKUP']) {
      expect(parse({ ...data, data: { consumerSearchShipments: { totalHits: 1, hits: [{ ...hit(data), status: { main, subStatus: [] } }] } } }, NUMBER)
        .pickup_point).toBeNull();
    }
    // The code of the locker the parcel left opens nothing any more.
    hit(data).status.main = 'RETURN_IN_TRANSPORT';
    expect(parse(data, NUMBER)).not.toHaveProperty('pickup_code');
  });

  describe('opening hours of the point where the parcel waits', () => {
    const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
    const entry = (dayOfWeek: string, opens: string | null, closes: string | null, more: object = {}) =>
      ({ closed: false, open24h: false, opens, closes, dayOfWeek, validFrom: null, validThrough: null, ...more });
    const ordinary = DAYS.map((day) => day === 'SUNDAY' ? entry(day, null, null, { closed: true }) : entry(day, '07:10:00', '20:40:00'));
    // A Wednesday in Finland, where the UTC day is still Tuesday.
    const readAt = new Date('2026-01-13T22:30:00Z');
    const hours = (openingHours: unknown, exceptions: unknown = [], main = 'READY_FOR_PICKUP') => {
      const data = fixture('ready-for-pickup');
      hit(data).status.main = main;
      Object.assign(hit(data).pickupPoint, { openingHours, exceptions });
      return parse(data, NUMBER, readAt);
    };
    const day = [['07:10', '20:40']];

    it('reads the week and the days that differ', () => {
      expect(hours(ordinary).pickup_hours).toEqual({ time_zone: 'Europe/Helsinki', read_at: '2026-01-13T22:30:00Z', week: [day, day, day, day, day, day, []] });
      const split = [...ordinary.slice(1), entry('MONDAY', '14:00:00', '18:00:00'), entry('MONDAY', '08:00:00', '12:00:00')];
      expect(hours(split).pickup_hours?.week?.[0]).toEqual([['08:00', '12:00'], ['14:00', '18:00']]);
      expect(hours(DAYS.map((name) => entry(name, null, null, { open24h: true }))).pickup_hours?.week?.[6]).toEqual([['00:00', '24:00']]);
      const { days, week } = hours(ordinary, [
        { closed: true, open24h: false, opens: null, closes: null, validFrom: '2026-01-12', validThrough: '2026-01-15' },
        { closed: false, open24h: false, opens: '10:00:00', closes: '13:00:00', validFrom: '2026-01-30', validThrough: null },
      ]).pickup_hours!;
      expect(days).toEqual({ '2026-01-14': [], '2026-01-15': [], '2026-01-30': [['10:00', '13:00']] });
      expect(week?.[2]).toEqual(day);
    });

    it('leaves a day unknown when its hours change or contradict each other', () => {
      // From Friday the 16th on, other hours: those in force on each day of the coming week.
      const changing = [...ordinary.map((value) => ({ ...value, validThrough: '2026-01-15' })), entry('FRIDAY', '09:00:00', '15:00:00', { validFrom: '2026-01-16' })];
      expect(hours(changing).pickup_hours?.week).toEqual([null, null, day, day, [['09:00', '15:00']], null, null]);
      expect(hours([...ordinary, entry('MONDAY', null, null, { closed: true })]).pickup_hours?.week?.[0]).toBeNull();
      const unread = [{ closed: false, open24h: false, opens: '13:00:00', closes: '09:00:00', validFrom: '2026-01-15', validThrough: '2026-01-15' }];
      expect(hours(ordinary, unread).pickup_hours).toMatchObject({ week: [day, day, day, null, day, day, []] });
      expect(hours(ordinary, unread).pickup_hours).not.toHaveProperty('days');
    });

    it('gives none away from the point, for an unexpected shape, or for a week without hours', () => {
      for (const main of ['IN_TRANSPORT', 'DELIVERED', 'RETURN_READY_FOR_PICKUP']) expect(hours(ordinary, [], main)).not.toHaveProperty('pickup_hours');
      for (const odd of [null, 'open', [], [null, 7], {}, DAYS.map((name) => entry(name, null, null, { closed: true })), ordinary.map((value) => ({ ...value, validFrom: 3 }))]) {
        const result = hours(odd);
        expect(result.events).toHaveLength(2);
        expect(result.pickup_point).toBeTruthy();
        expect(result).not.toHaveProperty('pickup_hours');
      }
      for (const odd of ['none', [null], [{ closed: true }]]) expect(hours(ordinary, odd)).not.toHaveProperty('pickup_hours');
      const refused = { ...fixture('ready-for-pickup'), errors: [{ errorType: 'Unauthorized', path: ['consumerSearchShipments', 'hits', 0, 'pickupPoint', 'openingHours'] }] };
      expect(parse(refused, NUMBER).pickup_point).toBeTruthy();
    });
  });

  it('says a signature is asked at the door, while the parcel is still to come', () => {
    const signed = (delivery: object, main = 'IN_TRANSPORT') => {
      const data = fixture();
      hit(data).status.main = main;
      Object.assign(hit(data).delivery, delivery);
      return parse(data, NUMBER).signature_required;
    };
    expect(signed({ method: 'DESTINATION_ADDRESS', signatureRequired: true })).toBe(true);
    expect(signed({ method: 'YARD', signatureRequired: true }, 'IN_DELIVERY')).toBe(true);
    // Left at the doorstep, collected at a point, and already delivered.
    expect(signed({ method: 'DESTINATION_ADDRESS', signatureRequired: false })).toBeUndefined();
    expect(signed({ method: 'PICKUP_POINT', signatureRequired: true })).toBeUndefined();
    expect(signed({ method: 'DESTINATION_ADDRESS', signatureRequired: true }, 'DELIVERED')).toBeUndefined();
    expect(signed({ method: null, signatureRequired: 'true' })).toBeUndefined();
  });

  it('says why an item waits at customs or goes back, in the explanation beside that scan', () => {
    const scan = (hour: number, eventDescription: string, reasonDescription: string | null) =>
      ({ eventDescription, reasonDescription, city: 'EXAMPLE CITY', timestamp: `2026-01-11T${String(hour).padStart(2, '0')}:00:00Z` });
    const reason = (status: object, ...events: object[]) => {
      const data = fixture();
      Object.assign(hit(data), { status, events });
      const result = parse(data, NUMBER);
      expect(viewerText(result)).not.toContain('waiting_reason":"');
      return result.waiting_reason;
    };
    const back = scan(9, 'The item has been returned to the sender.', 'The recipient refused to accept the delivery.');
    const sorting = scan(12, 'The item is in sorting.', 'Items are usually sorted 1–2 times.');
    expect(reason({ main: 'RETURN_IN_TRANSPORT', subStatus: [] }, back, sorting)).toBe('The recipient refused to accept the delivery.');
    // Without the label for the return, a hold the item has left behind is no reason for it.
    const held = scan(9, 'Shipment held', 'The address was incomplete.');
    expect(reason({ main: 'RETURN_IN_TRANSPORT', subStatus: [] }, held)).toBe('The address was incomplete.');
    expect(reason({ main: 'RETURN_IN_TRANSPORT', subStatus: [] }, held, scan(10, 'The item is out for delivery.', null), sorting)).toBeUndefined();
    const directed = scan(9, 'The item has been directed to customs', 'A customs declaration must be filled out.');
    const customs = { main: 'IN_TRANSPORT', subStatus: ['IN_CUSTOMS_PROCESS'] };
    expect(reason(customs, directed, scan(10, 'We sent the recipient an email about the item.', 'A message.'))).toBe('A customs declaration must be filled out.');
    // Once the item moves on, or is delivered back, the reason is over; a label's meaning is none.
    expect(reason(customs, directed, sorting)).toBeUndefined();
    expect(reason({ main: 'IN_TRANSPORT', subStatus: [] }, directed)).toBeUndefined();
    expect(reason({ main: 'RETURN_DELIVERED', subStatus: [] }, back)).toBeUndefined();
    expect(reason({ main: 'RETURN_IN_TRANSPORT', subStatus: [] }, sorting)).toBeUndefined();
    expect(reason({ main: 'RETURN_IN_TRANSPORT', subStatus: [] }, scan(9, 'The item has been returned to the sender.', 'The item has been returned to the sender.'))).toBeUndefined();
  });

  it('reads the delivery time as the tracker shows it, while the parcel is still to come', () => {
    const data = fixture();
    const estimate = (time: object | null, main = 'IN_TRANSPORT') => {
      const { expected_delivery, expected_delivery_from, expected_delivery_withdrawn } = parse({ data: { consumerSearchShipments: { totalHits: 1,
        hits: [{ ...hit(data), status: { main, subStatus: [] }, delivery: { ...hit(data).delivery, time } }] } } }, NUMBER);
      return { expected_delivery, expected_delivery_from, expected_delivery_withdrawn };
    };
    const slot = { type: 'CONFIRMED', timestamp: '2026-01-14T08:40:00.000Z', timestampLatest: '2026-01-14T10:40:00.000Z' };
    const window = { expected_delivery_from: '2026-01-14T10:40:00+02:00', expected_delivery: '2026-01-14T12:40:00+02:00' };
    expect(estimate(slot)).toEqual(window);
    expect(estimate({ ...slot, type: 'SELECTED' }, 'IN_DELIVERY')).toEqual(window);
    // An estimate, and a slot without an end, are shown by their day in Finland.
    expect(estimate({ type: 'ESTIMATED', timestamp: '2026-01-14T22:30:00.000Z', timestampLatest: '2026-01-15T22:30:00.000Z' })).toEqual({ expected_delivery: '2026-01-15' });
    expect(estimate({ ...slot, timestampLatest: null })).toEqual({ expected_delivery: '2026-01-14' });
    // The tracker heads a delayed one as the original estimate.
    expect(estimate({ ...slot, type: 'DELAYED' })).toEqual({ expected_delivery_withdrawn: true });
    for (const none of [null, { ...slot, type: 'ESTIMATION_OF_DELIVERY_TIME_SELECTION' }, { ...slot, type: 'NEW_TYPE' }, { ...slot, timestamp: '2026-01-14' }]) {
      expect(estimate(none)).toEqual({});
    }
    for (const main of ['READY_FOR_PICKUP', 'DELIVERED', 'RETURN_IN_TRANSPORT', 'RETURN_DELIVERED']) expect(estimate(slot, main)).toEqual({});
  });

  it('lets the scans of an inbound item outrank a main status still at pre-advice', () => {
    const data = fixture();
    const waiting = (main: string, events: object[]) => parse({ data: { consumerSearchShipments: { totalHits: 1, hits: [{
      ...hit(data), status: { main, subStatus: [] }, events,
    }] } } }, NUMBER);
    const advice = { eventDescription: 'We have received information about an upcoming delivery from the sender', city: '', timestamp: '2026-01-10T09:00:00Z' };
    const mailed = { eventDescription: 'Item is in transport in country of origin.', city: '', timestamp: '2026-01-11T09:00:00Z' };
    const departed = { eventDescription: 'Item has departed from country of origin', city: '', timestamp: '2026-01-12T09:00:00Z' };
    const notice = { eventDescription: 'We sent the recipient a text message about the item', city: '', timestamp: '2026-01-13T09:00:00Z' };
    for (const main of ['WAITING', 'ORDER_RECEIVED']) {
      expect(waiting(main, [departed, mailed])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_status: main });
      expect(waiting(main, [notice, departed])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
      expect(waiting(main, [advice])).toMatchObject({ status: 'pending', current_stage: 'registered' });
      expect(waiting(main, [])).toMatchObject({ status: 'pending', current_stage: 'registered' });
    }
    // A main status past pre-advice keeps its own stage.
    expect(waiting('READY_FOR_PICKUP', [departed])).toMatchObject({ current_stage: 'ready_for_pickup' });
    // Posti receiving the item for transport after the origin's sorting and dispatch is the item on its way.
    const sorted = { eventDescription: 'The item is in sorting.', city: 'SYNTHETIC HUB', timestamp: '2026-01-11T09:00:00Z' };
    const sent = { eventDescription: 'The item is on its way to the destination country.', city: 'SYNTHETIC HUB', timestamp: '2026-01-11T12:00:00Z' };
    const received = { eventDescription: 'Item received for transport', city: 'SYNTHETICTOWN', timestamp: '2026-01-14T09:00:00Z' };
    const inbound = waiting('WAITING', [received, sent, sorted, advice]);
    expect(inbound).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(inbound.events?.map(event => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'registered']);
    // Its receipt before any movement stays the acceptance.
    expect(waiting('WAITING', [received, advice]).events?.map(event => event.stage)).toEqual(['accepted', 'registered']);
    // Posti's main status says received for that receipt too: the parcel is on its way, as its newest scan reads.
    expect(waiting('RECEIVED', [received, sent, sorted, advice])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_status: 'RECEIVED' });
    expect(waiting('RECEIVED', [notice, received, sorted])).toMatchObject({ current_stage: 'in_transit' });
    expect(waiting('RECEIVED', [received, advice])).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(waiting('RECEIVED', [])).toMatchObject({ current_stage: 'accepted' });
  });

  it('reads its copies of a Polish, French, Albanian, German, Belgian or Chinese post\'s scans in the country of origin on that post\'s clock', () => {
    const data = fixture();
    const times = (number: string, events: object[]) => parse({ data: { consumerSearchShipments: { totalHits: 1, hits: [{
      ...hit(data), displayId: number, packages: [], events,
    }] } } }, number).events?.map((event) => event.time);
    // Poczta Polska's own scans at 11:44 and 15:26 Warsaw time; Posti shows them at 12:44 and 16:26 Helsinki time.
    const departed = { eventDescription: 'Item has departed from country of origin', city: 'ULKOMAILLA', timestamp: '2026-10-23T09:44:00Z' };
    const mailed = { eventDescription: 'Item is in transport in country of origin.', reasonDescription: 'The item has been mailed in the country of origin.',
      city: '', timestamp: '2026-10-22T13:26:00Z' };
    const arrived = { eventDescription: 'Item arrived in the destination country', city: '', timestamp: '2026-10-24T12:02:35Z' };
    expect(times('CW123456785PL', [{ ...departed, city: 'Skannaus ulkomailla IPS' }])).toEqual(['2026-10-23T12:44:00+02:00']);
    const sorted = { eventDescription: 'Item is in sorting', city: 'EXAMPLE CITY', timestamp: '2026-10-25T08:00:00Z' };
    expect(times('CW123456785PL', [departed, mailed, arrived, sorted]))
      .toEqual(['2026-10-25T08:00:00Z', '2026-10-24T12:02:35Z', '2026-10-23T12:44:00+02:00', '2026-10-22T16:26:00+02:00']);
    // In winter too: Helsinki's 11:00 is Paris's.
    expect(times('CW123456785FR', [{ ...departed, timestamp: '2026-01-12T09:00:00Z' }])).toEqual(['2026-01-12T11:00:00+01:00']);
    // Posta Shqiptare's acceptance at 11:05 Tirana time, which Posti shows at 11:05 Helsinki time.
    expect(times('CW123456785AL', [{ ...mailed, timestamp: '2026-10-27T09:05:00Z' }])).toEqual(['2026-10-27T11:05:00+01:00']);
    // China Post's acceptance at 14:05 and its export customs at 09:12 Beijing time, which Posti shows at 14:05 and
    // 09:12 Helsinki time: read as Posti states them, the departure came hours after it happened.
    expect(times('RD123456785CN', [{ ...departed, timestamp: '2026-11-26T07:12:00Z' }, { ...mailed, timestamp: '2026-11-24T12:05:00Z' }]))
      .toEqual(['2026-11-26T09:12:00+08:00', '2026-11-24T14:05:00+08:00']);
    // DHL's processing in the origin parcel centre an hour after Posti's instant for it, bpost's departure as JS Express has it.
    expect(times('CW123456785DE', [{ ...mailed, timestamp: '2026-11-24T15:05:00Z' }])).toEqual(['2026-11-24T17:05:00+01:00']);
    expect(times('CW123456785BE', [{ ...departed, timestamp: '2026-11-24T15:05:00Z' }])).toEqual(['2026-11-24T17:05:00+01:00']);
    // Another post's item, Posti's own number, and a scan naming a place keep Posti's time.
    expect(times('CW123456785SE', [departed])).toEqual(['2026-10-23T09:44:00Z']);
    expect(times('JJFI12345678901234567', [departed])).toEqual(['2026-10-23T09:44:00Z']);
    expect(times('CW123456785PL', [{ ...departed, city: 'EXAMPLE CITY' }])).toEqual(['2026-10-23T09:44:00Z']);
  });

  it('keeps the pickup point a delivered parcel was collected from, and no other', () => {
    const data = fixture('ready-for-pickup');
    const delivered = (events: object[]) => parse({ data: { consumerSearchShipments: { totalHits: 1, hits: [{
      ...hit(data), status: { main: 'DELIVERED', subStatus: [] }, events: [...events, ...hit(data).events],
    }] } } }, NUMBER).pickup_point;
    const collected = { eventDescription: 'The item has been delivered', city: 'EXAMPLE CITY', timestamp: '2026-01-13T09:00:00Z' };
    const notice = { eventDescription: 'We sent the recipient an email about the item.', city: '', timestamp: '2026-01-12T10:00:00Z' };
    expect(delivered([collected, notice])).toBe('Example parcel locker\nExample street 1\n00000 EXAMPLE CITY');
    // Taken back out for delivery after waiting: delivered to the door, not collected.
    expect(delivered([collected, { eventDescription: 'Item is out for delivery', city: 'EXAMPLE CITY', timestamp: '2026-01-13T07:00:00Z' }]))
      .toBeNull();
    expect(parse(fixture('delivered-abroad'), 'CE123456785FI').pickup_point).toBeNull();
  });

  it.each([
    ['a private locker', { type: 'LOCKER_PRIVATE' }, 'Example parcel locker\nExample street 1\n00000 EXAMPLE CITY'],
    ['an unknown type', { type: 'UNKNOWN' }, 'Example parcel locker\nExample street 1\n00000 EXAMPLE CITY'],
    ['no type', { type: null }, 'Example parcel locker\nExample street 1\n00000 EXAMPLE CITY'],
    ['no street', { address: { publicName: 'Example parcel locker', postcode: '00000', city: 'EXAMPLE CITY' } }, 'Example parcel locker\nEXAMPLE CITY'],
    ['no town', { address: { publicName: 'Example parcel locker', streetAddress: 'Example street 1' } }, 'Example parcel locker'],
    ['no name', { address: { streetAddress: 'Example street 1', postcode: '00000', city: 'EXAMPLE CITY' } }, null],
    ['no point', null, null],
  ])('writes what the reply gives of a pickup point with %s', (_case, change, expected) => {
    const data = fixture('ready-for-pickup');
    hit(data).pickupPoint = change && { ...hit(data).pickupPoint, ...change };
    expect(parse(data, NUMBER).pickup_point).toBe(expected);
  });

  it('gives scans abroad no location rather than Posti\'s "abroad" label', () => {
    const result = parse(fixture('delivered-abroad'), 'CE123456785FI');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', pickup_point: null });
    expect(result.events?.map((event) => [event.location, event.stage])).toEqual([
      ['', 'delivered'], ['', 'in_transit'], ['', 'in_transit'], ['', 'in_transit'],
      ['EXAMPLE AIRPORT', 'in_transit'], ['Example post office', 'accepted'],
    ]);
    const data = fixture('delivered-abroad');
    hit(data).events = [{ eventDescription: 'Item has been registered', city: ' ulkomailla ', timestamp: '2026-01-13T16:00:00Z' }];
    expect(parse(data, 'CE123456785FI').events?.[0]?.location).toBe('');
    // Nor is "Posti kuljetus" ("Posti transport"), on a scan between two sites, a place.
    // Nor the tool that writes to the recipient.
    for (const city of ['Posti kuljetus', 'Postikuljetus', 'NTF Notification Tool']) {
      hit(data).events = [{ eventDescription: 'The item is in transport', city, timestamp: '2026-01-13T16:00:00Z' }];
      expect(parse(data, 'CE123456785FI').events?.[0]?.location).toBe('');
    }
    // The row stored with that tool as its place keeps it.
    const stored = { stage: 'pending', description: 'We sent the recipient a text message about the item.', location: 'NTF Notification Tool', providerCode: '' };
    expect(sameInstantIdentityPolicy.matches!({ ...stored, location: '' }, stored)).toBe(true);
    // A town whose name only begins with it keeps its place.
    hit(data).events = [{ eventDescription: 'Item accepted from transport', city: 'Postikuljetuskeskus', timestamp: '2026-01-13T16:00:00Z' }];
    expect(parse(data, 'CE123456785FI').events?.[0]?.location).toBe('Postikuljetuskeskus');
  });

  it('rejects wrong, duplicate and multi-parcel identities', () => {
    expect(() => parse(fixture(), 'CW000000005FR')).toThrow('different or ambiguous');
    const duplicate = fixture();
    duplicate.data.consumerSearchShipments.hits.push(structuredClone(hit(duplicate)));
    expect(() => parse(duplicate, NUMBER)).toThrow('ambiguous');
    const group = fixture();
    hit(group).packages = [{ trackingNumber: 'CW000000005FR', events: [] }];
    expect(() => parse(group, NUMBER)).toThrow('multi-parcel');
  });

  it.each([null, {}, { data: null }, { data: { consumerSearchShipments: { totalHits: 1, hits: [] } } }])(
    'does not classify malformed/partial responses as not found', (data) => {
      expect(() => parse(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    },
  );

  it('recognizes only a complete zero-hit response as not found', () => {
    expect(() => parse({ data: { consumerSearchShipments: { totalHits: 0, hits: [] } } }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    const data = fixture(); data.errors = [{ message: 'Resolver unavailable' }];
    expect(() => parse(data, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps pre-advice and unknown codes from inventing progress', () => {
    const data = fixture(); hit(data).events = [];
    hit(data).status = { main: 'ORDER_RECEIVED', subStatus: [] };
    expect(parse(data, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: null });
    hit(data).status.main = 'NEW_UNKNOWN_CODE';
    expect(parse(data, NUMBER)).toMatchObject({ status: 'unknown', provider_status: 'NEW_UNKNOWN_CODE' });
    expect(parse(data, NUMBER).current_stage).toBeUndefined();
  });

  it('reads an item listed without a scan as known, and keeps the details Posti gives of one', () => {
    const data = fixture();
    Object.assign(hit(data), { events: [], status: { main: 'WAITING', subStatus: [] }, measurements: null, pickupPoint: null, delivery: null });
    expect(() => parse(data, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    hit(data).delivery = { time: { type: 'ESTIMATED', timestamp: '2026-01-14T10:00:00.000Z', timestampLatest: null } };
    expect(parse(data, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered', expected_delivery: '2026-01-14', events: [] });
    // A status past the announcement is an answer of its own.
    Object.assign(hit(data), { delivery: null, status: { main: 'DELIVERED', subStatus: [] } });
    expect(parse(data, NUMBER)).toMatchObject({ status: 'delivered', events: [] });
  });

  it('preserves unknown event time and rejects invalid measurements without fabricating values', () => {
    const data = fixture(); hit(data).events = [{ eventDescription: 'New wording', timestamp: '2026-01-12T12:00:00' }];
    hit(data).measurements = { weight: { value: '-1', unit: 'kg' }, length: { value: '20', unit: 'unknown' } };
    const result = parse(data, NUMBER);
    expect(result).toMatchObject({ weight_kg: null, dimensions_text: null, last_update: null });
    expect(result.events?.[0]).toMatchObject({ time: '', stage: 'pending' });
  });

  it('reads the scans after an item leaves for its sender as its way back', () => {
    const data = fixture();
    const back = (main: string) => parse({ data: { consumerSearchShipments: { totalHits: 1, hits: [{ ...hit(data), status: { main, subStatus: [] }, events: [
      { eventDescription: 'Item is ready for a pick up.', city: 'EXAMPLE CITY', timestamp: '2026-01-10T09:00:00Z' },
      { eventDescription: 'The item has been returned to the sender.', city: 'EXAMPLE CITY', timestamp: '2026-01-18T09:00:00Z' },
      { eventDescription: 'The item is in sorting.', city: 'VANTAA', timestamp: '2026-01-19T09:00:00Z' },
      { eventDescription: 'We sent the recipient an email about the item.', city: '', timestamp: '2026-01-19T10:00:00Z' },
      { eventDescription: 'The item has been delivered.', city: 'VANTAA', timestamp: '2026-01-20T09:00:00Z' },
    ] }] } } }, NUMBER);
    expect(back('RETURN_IN_TRANSPORT')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back('RETURN_DELIVERED')).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(back('RETURN_DELIVERED').events?.map((event) => event.stage)).toEqual(['returned', 'pending', 'exception', 'exception', 'ready_for_pickup']);
    // A return given up: Posti has the item delivered to its recipient.
    expect(back('DELIVERED')).toMatchObject({ status: 'delivered', current_stage: 'delivered', events: [{ stage: 'delivered' }, {}, { stage: 'in_transit' }, {}, {}] });
  });

  it('reads the delivery of a return sent with a code of its own as the item returned', () => {
    const data = fixture();
    hit(data).status = { main: 'RETURN_DELIVERED', subStatus: [] };
    hit(data).events = [{ eventDescription: 'The item has been delivered', city: ' ', timestamp: '2026-01-20T09:00:00Z' },
      { eventDescription: 'The item is in sorting', city: 'VANTAA', timestamp: '2026-01-19T09:00:00Z' },
      { eventDescription: 'Sending code has been created', city: '', timestamp: '2026-01-18T09:00:00Z' }];
    const result = parse(data, NUMBER);
    expect(result).toMatchObject({ current_stage: 'returned' });
    expect(result.events?.map((event) => event.stage)).toEqual(['returned', 'in_transit', 'registered']);
  });

  it('does not confuse collection, customs release and return movement with delivery', () => {
    expect(postiStatus('READY_FOR_PICKUP', [])?.stage).toBe('ready_for_pickup');
    expect(postiStatus('IN_TRANSPORT', ['UNDECLARED'])?.stage).toBe('customs');
    for (const main of ['RETURN_WAITING', 'RETURN_IN_TRANSPORT', 'RETURN_READY_FOR_PICKUP']) expect(postiStatus(main, [])).toEqual({ status: 'exception', stage: 'exception' });
    expect(postiStatus('RETURN_DELIVERED', [])?.stage).toBe('returned');
    expect(postiEventStage('Item has been released for delivery.')).toBe('in_transit');
    expect(postiEventStage('We sent the recipient an email about the item.')).toBe('pending');
    expect(postiEventStage("Remember to clear customs and pay Posti's processing fee. If some of the customs information is still missing, wait.")).toBe('customs');
    expect(statusMap.stage('', "Remember to clear customs and pay Posti's processing fee. Customs clearance will only be possible later.")).toBe('customs');
  });

  it('reads the labels of Posti\'s published event list, and its notices as no movement', () => {
    const stages = (...labels: string[]) => labels.map((label) => postiEventStage(label));
    // At a pickup point, a terminal or in part, not with the recipient.
    expect(stages('Item delivered to an outlet for pickup.', 'Shelved in pickup point', 'Destination, Takeover by access point')).toEqual(Array(3).fill('ready_for_pickup'));
    expect(stages('The item has been delivered to the Åland Islands terminal.', 'The shipment has been partially delivered.', 'Delivered partially')).toEqual(Array(3).fill('in_transit'));
    // Its Finnish says that the item has been sorted.
    expect(stages('Print sorting')).toEqual(['in_transit']);
    expect(stages('Delivered to mailbox', 'Handed over to customer', 'Leaving parcel at the door', 'Collected from pickup point', 'Delivered. Picked up before return')).toEqual(Array(5).fill('delivered'));
    // The notice of arrival missed the recipient, the item waits all the same.
    expect(stages('The notice of arrival was not delivered to the recipient because the recipient could not be reached by telephone. The item can be picked up using the item ID or from a parcel locker using the locker code.'))
      .toEqual(['ready_for_pickup']);
    expect(stages('Delivery attempt made.', 'Unsuccessful delivery', 'Destination, Unsuccesful handover to parcelshop')).toEqual(Array(3).fill('failed_attempt'));
    expect(stages('The item has been damaged and cannot be delivered.', 'The item could not be delivered to the recipient or returned to the sender', 'The item is no longer in Posti’s possession.', 'Delivery of the item has been interrupted.'))
      .toEqual(Array(4).fill('exception'));
    expect(stages('The item has been directed to customs.', 'Item held by export customs/security')).toEqual(['customs', 'customs']);
    expect(stages('Out for delivery', 'Loaded for delivery')).toEqual(['out_for_delivery', 'out_for_delivery']);
    // Posti could not collect it from the sender.
    expect(stages('Pickup of the item failed.', 'Dropped off at sending point')).toEqual(['registered', 'accepted']);
    const answer = (description: string) => statusMapAnswer({ carrier: 'posti', providerCode: '', description });
    expect(answer('Delivery attempt made. The recipient could not be reached.')).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(answer('Delivery may be delayed by one day. Traffic.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Delivery may be delayed by one day. The packaging or cover has been damaged during Posti’s processing.')).toEqual({ kind: 'mapped', stage: 'exception' });
    for (const notice of ['A notice of arrival has been sent to the recipient by email.', 'Locker reservation extended', 'Customer service – Case Opened', 'The recipient’s phone number is not in service']) {
      expect(postiEventStage(notice)).toBe('pending');
      expect(answer(notice).kind).toBe('intentional_gap');
    }
  });

  it('starts the way back at a label that sends the item back, not at an earlier hold', () => {
    const data = fixture();
    hit(data).status = { main: 'RETURN_IN_TRANSPORT', subStatus: [] };
    hit(data).events = [
      { eventDescription: 'Shipment held', city: 'EXAMPLE CITY', timestamp: '2026-01-09T09:00:00Z' },
      { eventDescription: 'Item is ready for a pick up.', city: 'EXAMPLE CITY', timestamp: '2026-01-10T09:00:00Z' },
      { eventDescription: 'Item has not been collected.Returned to sender', city: 'EXAMPLE CITY', timestamp: '2026-01-18T09:00:00Z' },
      { eventDescription: 'The item is in sorting.', city: 'VANTAA', timestamp: '2026-01-19T09:00:00Z' },
    ];
    expect(parse(data, NUMBER).events?.map((event) => event.stage)).toEqual(['exception', 'exception', 'ready_for_pickup', 'exception']);
  });

  it.each([
    ['Item delivered to the recipient.', 'delivered'],
    ['Item has been registered', 'in_transit'],
    ['Item has arrived to destination country', 'in_transit'],
    ['Item is on the way to the recipient', 'in_transit'],
    ['Item is ready for delivery in destination country', 'in_transit'],
    ['Item in process in office of exchange.', 'in_transit'],
    ['The item is on its way to the destination country.', 'in_transit'],
    ['Item received for transport', 'accepted'],
    ['Item is in delivery transportation.', 'out_for_delivery'],
  ])('maps %s independently of the final state and explanatory reason', (description, stage) => {
    const data = fixture();
    hit(data).events = [{ eventDescription: description,
      reasonDescription: 'If customs clearance is needed, the recipient is notified. Otherwise it is delivered.',
      timestamp: '2026-01-01T12:00:00Z' }];
    expect(parse(data, NUMBER).events?.[0]?.stage).toBe(stage);
  });
});

describe('Posti anonymous transport', () => {
  it('uses two cold requests, then one warm request, with no browser or supplied credentials', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json(fixture()))
      .mockResolvedValueOnce(Response.json(fixture()));
    const tracker = new PostiTracker({ fetcher });
    await tracker.fetch(NUMBER); await tracker.fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[0]![0]).toBe('https://auth-service.posti.fi/api/v1/anonymous_token');
    const request = fetcher.mock.calls[1]![1]!;
    const body = JSON.parse(String(request.body));
    expect(body.variables).toEqual({ searchTerms: [NUMBER], locale: 'en' });
    expect(body.query).toContain('type: PUBLIC_SHIPMENTS');
    expect(body.query).toContain('pickupPoint { type lastCollectionDate address { publicName streetAddress postcode city } pickupDetails { pinCode }');
    expect(body.query).toContain('delivery { method signatureRequired time { type timestamp timestampLatest } destination { name street postcode city } }');
    expect(body.query).not.toMatch(/payments|userRole/);
    expect(request.cache).toBe('no-store');
    expect(request.redirect).toBe('error');
    expect(new Headers(request.headers).get('X-Posti-Token')).toMatch(/^Bearer fixture\./);
  });

  it.each(['http', 'graphql'])('refreshes an expired %s session once inside the same lookup', async (mode) => {
    const expired = () => mode === 'http' ? new Response('', { status: 401 })
      : Response.json({ errors: [{ errorType: 'Unauthorized' }] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json(fixture()));
    await expect(new PostiTracker({ fetcher }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(4);
    const failed = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(tokens()).mockResolvedValueOnce(expired());
    await expect(new PostiTracker({ fetcher: failed }).fetch(NUMBER)).rejects.toThrow('session expired');
    expect(failed).toHaveBeenCalledTimes(4);
  });

  it('does not retry throttling, malformed sessions, or ordinary GraphQL failures', async () => {
    for (const response of [new Response('', { status: 429 }), Response.json({ errors: [{ message: 'Unavailable' }] })]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(response);
      await expect(new PostiTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id_token: 'fixture', role_tokens: [{ type: 'account', token: 'fixture' }] }));
    await expect(new PostiTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('anonymous session');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('propagates cancellation and shares the deadline with token bootstrap', async () => {
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      abort.abort();
      expect(init?.signal?.aborted).toBe(true);
      return tokens();
    });
    await expect(new PostiTracker({ fetcher }).fetch(NUMBER, { signal: abort.signal })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>((resolve) => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted();
      return tokens();
    });
    // Wide enough that a busy runner cannot spend the whole budget before the token request starts.
    const started = Date.now();
    await expect(new PostiTracker({ fetcher: slow, timeoutMs: 250 }).fetch(NUMBER)).rejects.toThrow();
    expect(slow).toHaveBeenCalledTimes(1);
    expect(slow.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('normalizes safe identifiers and rejects invalid input before requesting a token', async () => {
    expect(normalizePostiTrackingNumber('cw 123.456-785 fr')).toBe(NUMBER);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new PostiTracker({ fetcher }).fetch('TRACK&admin=1')).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Posti recognition', () => {
  const makeAdapter = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER,
    trawl: null, browserExecutablePath: null, env: {} });

  it('recognizes identity-bound public history through the ordinary anonymous flow', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json(fixture()));
    const signal = new AbortController().signal;
    await expect(makeAdapter(fetcher).recognize!(NUMBER, { signal, budgetMs: 1_000 }))
      .resolves.toEqual({ known: true, lastActivityAt: '2026-01-12T13:00:00.000Z', finished: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal)).toBe(true);
  });

  it('knows an item Posti lists without a scan, with or without details', async () => {
    for (const change of [{}, { delivery: null, measurements: null }]) {
      const data = fixture();
      Object.assign(hit(data), { events: [], status: { main: 'WAITING', subStatus: [] }, ...change });
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json(data));
      await expect(makeAdapter(fetcher).recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: null });
    }
  });

  it('keeps clean not-found, wrong identity, and query failure distinct', async () => {
    const missing = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens())
      .mockResolvedValueOnce(Response.json({ data: { consumerSearchShipments: { totalHits: 0, hits: [] } } }));
    await expect(makeAdapter(missing).recognize!(NUMBER)).resolves.toEqual({ known: false });
    const wrong = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens()).mockResolvedValueOnce(Response.json(fixture()));
    await expect(makeAdapter(wrong).recognize!('CW000000005FR')).rejects.toMatchObject({ kind: 'schema' });
    const failed = vi.fn<typeof fetch>().mockResolvedValueOnce(tokens())
      .mockResolvedValueOnce(Response.json({ errors: [{ message: 'Resolver unavailable' }] }));
    await expect(makeAdapter(failed).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const invalid = vi.fn<typeof fetch>();
    await expect(makeAdapter(invalid).recognize!('TRACK&admin=1')).resolves.toEqual({ known: false });
    expect(invalid).not.toHaveBeenCalled();
  });
});
