import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { adapter, BpostTracker } from './adapter.js';
import { bpostPlaceName, normalizeBpostNumber, parseBpost } from './parser.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { classifyBpostStatus } from './status.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '000000000000000000000001';
const OTHER = '000000000000000000000002';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const payload = () => structuredClone(fixture);
/** Mail from outside the EU that waits for its import charges, the shipper's data recorded again after the request. */
const owing = (changes: Record<string, unknown> = {}) => {
  const value = payload();
  const scan = (time: string, description: string) => ({ date: '2026-01-05', time, key: { EN: { description } } });
  Object.assign(value.items[0], {
    events: [scan('20:10', 'Confirmation of preparation of the shipment received'), scan('19:57', 'Payment required'),
      scan('19:43', 'Awaiting presentation to Customs'), scan('19:42', 'Arrival at international depot'),
      scan('08:00', 'Item is announced / Landmark Global (bpost) received the information')],
    showPaymentRequired: true, activeStep: { name: 'awaiting_payment', knownProcessStep: 'AWAITING_CUSTOMS_PAYMENT' },
    customs: { Amount: 30.45, Currency: 'EUR', AdditionalDetails: { PaymentDueDate: '2026-01-20T19:57:00.000Z', Codes: [
      { Code: '123', Value: '3.10', Description: 'BELGIAN CUSTOMS RIGHTS' }, { Code: '125', Value: '20.00', Description: 'CUSTOMS FORMALITIES BPOST' },
      { Code: '126', Value: '7.35', Description: 'VAT IMPORT BELGIUM' }] } },
    ...changes });
  return value;
};
/** A parcel bpost hands to a partner abroad, found by its own barcode or by its sender's. */
const handedOver = (searched = 'CD123456785BE', changes: Record<string, unknown> = {}) => {
  const value = payload();
  Object.assign(value.items[0], { itemCode: 'CD123456785BE', searchCode: searched, senderBarcode: OTHER, productName: 'International Business',
    partnerName: 'DHL eCommerce EU', partnerDeliveryTrackingUrl: 'https://my.dhlparcel.nl/home/tracktrace/CD123456785BE', ...changes });
  return parseBpost(value, searched);
};
const POINT = 'Example Post Point\nExample Street 1\n1000 Example Town';

describe('bpost direct history', () => {
  it('reads the identity-bound timeline, its scans in Belgium on Brussels time', () => {
    const result = normalizeCarrierResult(parseBpost(payload(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-04T12:00:00+01:00',
      weight_kg: 0.32, dimensions_text: '26.1 × 7.5 × 38.4 cm', expected_delivery: null,
      delivered_at: '2026-01-04T12:00:00+01:00', destination_country: 'BE', pickup_point: POINT,
      receiver_name: 'Jane Example', receiver_address: 'Example Street 1, 1000 Example Town' });
    expect(result).not.toHaveProperty('international_tracking_number');
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'registered']);
    expect(result.events?.map((event) => event.time)).toEqual(['2026-01-04T12:00:00+01:00', '2026-01-03T12:00:00+01:00',
      '2026-01-03T10:00:00+01:00', '2026-01-02T12:00:00+01:00', '2026-01-01T12:00:00+01:00']);
    expect(result.events?.some((event) => event.local_time)).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|sender|actualDeliveryTime|activeStep/);
    const declared = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    const waiting = payload(); waiting.items[0].events.shift();
    waiting.items[0].latestAvailableTime = { day: '2026-01-16' };
    const left = payload(); left.items[0].events[0].key.EN.description = 'Item delivered in mailbox';
    const evidence: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.[0]?.location),
      weight: typeof result.weight_kg === 'number', dimensions: Boolean(result.dimensions_text), delivered_at: Boolean(result.delivered_at),
      pickup_point: Boolean(parseBpost(waiting, NUMBER).pickup_point), pickup_deadline: Boolean(parseBpost(waiting, NUMBER).pickup_deadline),
      import_charges: Boolean(parseBpost(owing(), NUMBER).import_charges), service_name: Boolean(handedOver().service_name),
      delivery_partner: Boolean(handedOver().delivery_carrier), canonical_tracking_number: Boolean(handedOver(OTHER).canonical_tracking_number),
      delivery_note: Boolean(parseBpost(left, NUMBER).delivery_note), delivery_tracking_number: Boolean(handedOver(OTHER).delivery_tracking_number) };
    for (const capability of declared.capabilities) expect(evidence[capability], capability).toBe(true);
  });

  it('requires both parcel and search identity and rejects ambiguous results', () => {
    const wrong = payload(); wrong.items[0].itemCode = OTHER;
    const alias = payload(); alias.items[0].searchCode = OTHER;
    const duplicate = payload(); duplicate.items.push(duplicate.items[0]);
    for (const value of [null, {}, { items: [] }, { items: [null] }, wrong, alias, duplicate]) {
      expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const multiple = payload(); multiple.items.unshift({ ...payload().items[0], itemCode: OTHER, searchCode: OTHER, events: [] });
    expect(parseBpost(multiple, NUMBER).status).toBe('delivered');
  });

  it("finds a parcel from abroad by its sender's barcode, which its item names", () => {
    const abroad = payload(); Object.assign(abroad.items[0], { itemCode: 'EA123456785BE', searchCode: NUMBER, senderBarcode: NUMBER });
    expect(parseBpost(abroad, NUMBER).status).toBe('delivered');
    abroad.items[0].senderBarcode = OTHER;
    expect(() => parseBpost(abroad, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('accepts only the explicit batch negative and leaves other errors inconclusive', () => {
    expect(() => parseBpost({ error: 'NO_DATA_FOUND' }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    for (const value of [{ error: 'NO_DATA_FOUND', items: [] }, { error: 'INVALID_POSTAL_CODE' }, { error: 'MAINTENANCE' }]) {
      expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('leaves out a scan bpost gives no words, and refuses an answer where none of several has any', () => {
    const wordless = { date: '2026-01-02', time: '15:00', key: {}, irregularity: false, location: { locationName: 'Example', countryCode: 'GB' } };
    const value = payload();
    value.items[0].events.splice(3, 0, wordless);
    expect(parseBpost(value, NUMBER)).toEqual(parseBpost(payload(), NUMBER));
    value.items[0].events = [wordless, { ...wordless, time: '16:00' }];
    expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // Alone, it is a parcel bpost lists without a word on it.
    value.items[0].events = [wordless];
    expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed' }));
    // Words missing in any other way are a changed answer, not a scan without words.
    for (const key of [undefined, null, { EN: {} }]) {
      const altered = payload();
      altered.items[0].events[0].key = key;
      expect(() => parseBpost(altered, NUMBER), JSON.stringify(key)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a listed parcel without a scan as held without history', () => {
    const empty = payload(); empty.items[0].events = [];
    expect(() => parseBpost(empty, NUMBER)).toThrowError(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed' }));
  });

  it.each(['2026-02-30', '2026-13-01', '', '01/04/2026'])('rejects invalid date %s without promoting earlier progress', (date) => {
    const value = payload(); value.items[0].events[0].date = date;
    expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['25:00', '12:60', '', '12:00Z'])('rejects invalid clock %s', (time) => {
    const value = payload(); value.items[0].events[0].time = time;
    expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects malformed or excessive scans and keeps provider order across countries', () => {
    for (const scan of [null, {}, { ...payload().items[0].events[0], key: { EN: { description: '' } } }]) {
      const value = payload(); value.items[0].events[0] = scan;
      expect(() => parseBpost(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const excessive = payload(); excessive.items[0].events = Array(501).fill(excessive.items[0].events[0]);
    expect(() => parseBpost(excessive, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const order = payload(); order.items[0].events[1].date = '2026-01-05';
    expect(parseBpost(order, NUMBER).last_update).toBe('2026-01-04T12:00:00+01:00');
    order.items[0].events.push(order.items[0].events[0]);
    expect(parseBpost(order, NUMBER).events).toHaveLength(5);
  });

  it('dates every scan of a national parcel on Brussels time, and keeps wall clocks a clock abroad may hold', () => {
    const national = payload();
    national.items[0].countryOfDepurture = 'BE';
    for (const event of national.items[0].events) event.location = { locationName: 'Example sorting centre' };
    national.items[0].events[0].date = '2026-07-01';
    expect(parseBpost(national, NUMBER).events?.map((event) => event.time)).toEqual(['2026-07-01T12:00:00+02:00',
      '2026-01-03T12:00:00+01:00', '2026-01-03T10:00:00+01:00', '2026-01-02T12:00:00+01:00', '2026-01-01T12:00:00+01:00']);
    const bySender = payload();
    bySender.items[0].sender = { countryCode: 'BE' };
    bySender.items[0].events[1].location = { locationName: 'Example sorting centre' };
    expect(parseBpost(bySender, NUMBER).events?.[1]).toMatchObject({ time: '2026-01-03T12:00:00+01:00' });
    // From abroad, a scan that names no country, or another one, keeps its wall clock.
    const imported = payload();
    imported.items[0].countryOfDepurture = 'NL';
    imported.items[0].events[3].location = { locationName: 'Example hub' };
    imported.items[0].events[4].location = { locationName: 'Example hub', countryCode: 'NL' };
    const events = parseBpost(imported, NUMBER).events ?? [];
    expect(events[0]).toMatchObject({ time: '2026-01-04T12:00:00+01:00' });
    expect(events.slice(3)).toEqual([expect.objectContaining({ local_time: '2026-01-02T12:00:00', location: 'Example hub' }),
      expect.objectContaining({ local_time: '2026-01-01T12:00:00', location: 'Example hub, NL' })]);
    expect(events.slice(3).some((event) => event.time)).toBe(false);
    // A scan that names no place at all is bpost's own record, on Brussels time.
    const placeless = payload();
    placeless.items[0].countryOfDepurture = 'NL';
    delete placeless.items[0].events[2].location;
    placeless.items[0].events[3].location = { locationName: '', countryCode: '' };
    expect(parseBpost(placeless, NUMBER).events?.slice(2, 4).map((event) => event.time))
      .toEqual(['2026-01-03T10:00:00+01:00', '2026-01-02T12:00:00+01:00']);
    // Sent abroad, the partner's scans relayed under its office keep its wall clock. bpost's own
    // records of the partner's steps, naming the country alone or a town there, are on Brussels time.
    const exported = payload();
    exported.items[0].countryOfDepurture = 'BE';
    exported.items[0].receiver = { countryCode: 'PT' };
    exported.items[0].events[0].location = { locationName: 'PTLISL Portugal PT', countryCode: 'PT' };
    exported.items[0].events[1].location = { locationName: '', countryCode: 'PT' };
    exported.items[0].events[2].location = { locationName: 'Example town, 11', countryCode: 'PT' };
    exported.items[0].events[3].location = { locationName: 'Example hub', countryCode: 'NL' };
    const abroad = parseBpost(exported, NUMBER).events ?? [];
    expect(abroad[0]).toMatchObject({ local_time: '2026-01-04T12:00:00', location: 'PTLISL, Portugal' });
    expect(abroad.slice(1, 3).map((event) => event.time)).toEqual(['2026-01-03T12:00:00+01:00', '2026-01-03T10:00:00+01:00']);
    expect(abroad[3]).toMatchObject({ local_time: '2026-01-02T12:00:00', location: 'Example hub, NL' });
    // The partner's scan under its office of exchange's code alone keeps its wall clock too; another
    // country's code there is no office of the partner.
    const exchange = payload();
    exchange.items[0].countryOfDepurture = 'BE';
    exchange.items[0].receiver = { countryCode: 'HK' };
    exchange.items[0].events[0].location = { locationName: 'HKHKGA', countryCode: 'HK' };
    exchange.items[0].events[1].location = { locationName: '', countryCode: 'HK' };
    exchange.items[0].events[2].location = { locationName: 'PTLISL', countryCode: 'HK' };
    const exchanged = parseBpost(exchange, NUMBER).events ?? [];
    expect(exchanged[0]).toMatchObject({ local_time: '2026-01-04T12:00:00', location: 'HKHKGA, HK' });
    expect(exchanged[0]).not.toHaveProperty('time');
    expect(exchanged.slice(1, 3).map((event) => event.time)).toEqual(['2026-01-03T12:00:00+01:00', '2026-01-03T10:00:00+01:00']);
    // The office's name already gives its country twice, padded in columns. An office of exchange keeps its code;
    // another code, a number or another country's office, does not. A name that is not the country's keeps the code after it.
    const offices = payload();
    offices.items[0].countryOfDepurture = 'BE';
    offices.items[0].receiver = { countryCode: 'FR' };
    offices.items[0].events[0].location = { locationName: 'FRXXXA  France              FR', countryCode: 'FR' };
    offices.items[0].events[1].location = { locationName: '000000  France              FR', countryCode: 'FR' };
    offices.items[0].events[2].location = { locationName: 'FRXXXA  Example             FR', countryCode: 'FR' };
    offices.items[0].events[3].location = { locationName: 'PTLISL  Portugal            PT', countryCode: 'FR' };
    offices.items[0].events[4].location = { locationName: 'PTLISL  France              FR', countryCode: 'FR' };
    expect((parseBpost(offices, NUMBER).events ?? []).slice(0, 5).map((event) => event.location))
      .toEqual(['FRXXXA, France', 'France', 'FRXXXA Example FR, FR', 'PTLISL Portugal PT, FR', 'France']);
    // The hour the change to summer time skips has no instant; the repeated one takes its first.
    const changes = payload();
    changes.items[0].events[0] = { ...changes.items[0].events[0], date: '2026-03-29', time: '02:30' };
    changes.items[0].events[1] = { ...changes.items[0].events[1], date: '2026-10-25', time: '02:30' };
    const [skipped, repeated] = parseBpost(changes, NUMBER).events ?? [];
    expect(skipped).toMatchObject({ local_time: '2026-03-29T02:30:00' });
    expect(skipped).not.toHaveProperty('time');
    expect(repeated).toMatchObject({ time: '2026-10-25T02:30:00+02:00' });
    expect(parseBpost(changes, NUMBER)).toMatchObject({ last_update: null, last_update_local: '2026-03-29T02:30:00' });
  });

  it('leaves out the names that are no place, and lets scans stored with them keep their rows', () => {
    const coded = payload();
    coded.items[0].countryOfDepurture = 'NL';
    coded.items[0].events[3].location = { locationName: 'PSM IN PARCELS' };
    coded.items[0].events[4].location = { locationName: ' lci ' };
    coded.items[0].events[2].location = { locationName: 'Example hub' };
    const events = parseBpost(coded, NUMBER).events ?? [];
    // bpost's own records with no place, on Brussels time; a readable name stays, on its wall clock.
    expect(events.slice(3)).toEqual([expect.objectContaining({ time: '2026-01-02T12:00:00+01:00', stage: 'in_transit' }),
      expect.objectContaining({ time: '2026-01-01T12:00:00+01:00', stage: 'registered' })]);
    expect(events.slice(3).some((event) => event.location)).toBe(false);
    expect(events[2]).toMatchObject({ local_time: '2026-01-03T10:00:00', location: 'Example hub' });
    expect(bpostPlaceName('PSM IN PARCELS')).toBe('');
    expect(bpostPlaceName('PSM AX BEUMER')).toBe('');
    expect(bpostPlaceName('TRI ISC NBX')).toBe('');
    expect(bpostPlaceName('PSM Example')).toBe('PSM Example');
    // A sorting machine named after its town gives the town.
    expect(['EXAMPLE TOWN X Sector sorting', 'Example Town X Parcel Sorter', 'Example Town X MANU SORTER', 'NEW EXAMPLE TOWN X'].map(bpostPlaceName))
      .toEqual(['EXAMPLE TOWN', 'Example Town', 'Example Town', 'NEW EXAMPLE TOWN X']);
    const national = payload();
    national.items[0].countryOfDepurture = 'BE';
    for (const event of national.items[0].events) event.location = { locationName: 'Example sorting centre' };
    const scans = (parseBpost(national, NUMBER).events ?? []).map((event) => ({ time: event.time, stage: event.stage ?? '',
      description: event.description ?? '', location: event.location ?? '', providerCode: '' }));
    // What an earlier release stored: the sorted scan placed at the sorting line, the announcement at "LCI".
    const placed = ['Example sorting centre', 'Example sorting centre', 'Example sorting centre', 'PSM IN PARCELS', 'LCI'];
    const stored = scans.map((scan, index) => ({ ...scan, location: placed[index]! }));
    const incoming = scans.map((scan, index) => (index >= 3 ? { ...scan, location: '' } : scan));
    const policy = sameInstantIdentityPolicy('bpost', { supportsScanMatching: true })!;
    // As the app matches: one row at the scan's instant, and that row matching no other scan of the batch.
    const takenOver = incoming.map((scan) => {
      const rows = stored.filter((row) => row.time === scan.time && policy.matches!(scan, row));
      const others = incoming.filter((other) => other.time === scan.time && rows[0] && policy.matches!(other, rows[0]));
      return rows.length === 1 && others.length === 1 ? rows[0]!.location : null;
    });
    expect(takenOver).toEqual([null, null, null, 'PSM IN PARCELS', 'LCI']);
    // A row stored at a readable place is not taken over by a scan that names none.
    expect(policy.matches!(incoming[3]!, { ...stored[3]!, location: 'Example sorting centre' })).toBe(false);
    for (const suffix of ['', ', BE']) {
      expect(policy.matches!({ ...incoming[3]!, location: `EXAMPLE TOWN${suffix}` }, { ...stored[3]!, location: `EXAMPLE TOWN X Sector sorting${suffix}` })).toBe(true);
    }
  });

  it("lets a scan stored at a partner's office with its country code added keep its row", () => {
    const policy = sameInstantIdentityPolicy('bpost', { supportsScanMatching: true })!;
    const scan = { time: '2026-01-04T12:00:00', stage: 'in_transit', description: 'Arrival at international depot', location: 'FRXXXA, France', providerCode: '' };
    expect(policy.matches!(scan, { ...scan, location: 'FRXXXA France FR, FR' })).toBe(true);
    expect(policy.matches!({ ...scan, location: 'France' }, { ...scan, location: '000000 France FR, FR' })).toBe(true);
    expect(policy.matches!(scan, { ...scan, location: '000000 France FR, FR' })).toBe(false);
    expect(policy.matches!(scan, { ...scan, location: 'FRXXXA France FR, FR', description: 'Departure to distribution network' })).toBe(false);
    expect(policy.matches!(scan, { ...scan, location: 'PTLISL Portugal PT, PT' })).toBe(false);
    expect(policy.matches!({ ...scan, location: 'Example hub, FR' }, { ...scan, location: 'Example hub, FR' })).toBe(false);
  });

  it('asks for the import charges mail from outside the EU owes, until they are paid', () => {
    const result = normalizeCarrierResult(parseBpost(owing(), NUMBER));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Payment required',
      last_update: '2026-01-05T19:57:00+01:00', import_charges: { currency: 'EUR', customs: 10.45, carrier_fee: 20, paid: false } });
    // The shipper's data recorded after the request is a notice under it.
    expect(result.events!.map((event) => [event.stage, event.stage_source, event.recipient_action])).toEqual([
      ['customs', 'none', undefined], ['customs', undefined, 'duties'], ['customs', undefined, undefined],
      ['in_transit', undefined, undefined], ['registered', undefined, undefined]]);
    const paid = normalizeCarrierResult(parseBpost(owing({ showPaymentRequired: false, customsPaymentStatus: 'PAID' }), NUMBER));
    expect(paid.import_charges).toEqual({ currency: 'EUR', customs: 10.45, carrier_fee: 20, paid: true });
    expect(paid.events!.some((event) => event.recipient_action)).toBe(false);
    // A sum without bpost's own fee stands whole, one bpost no longer asks for says nothing of its payment, and none owed says nothing.
    const charges = (customs: unknown) => parseBpost(owing({ showPaymentRequired: false, customs }), NUMBER).import_charges;
    expect(charges({ Amount: 12.5, Currency: 'EUR' })).toEqual({ currency: 'EUR', customs: 12.5 });
    for (const none of [{ Amount: 0, Currency: 'EUR' }, { Amount: '12.50', Currency: 'EUR' }, { Amount: 12.5 }, null]) expect(charges(none)).toBeUndefined();
  });

  it('files the same data recorded once the item moved on as it files any late record', () => {
    const moved = owing();
    moved.items[0].events.splice(1, 0, { date: '2026-01-05', time: '20:05', key: { EN: { description: 'Departure to distribution network' } } });
    expect(parseBpost(moved, NUMBER).events!.slice(0, 3).map((event) => [event.stage, event.stage_source]))
      .toEqual([['registered', undefined], ['in_transit', undefined], ['customs', undefined]]);
  });

  it("keeps arrivals written at the minute of Landmark Global's announcement as notices without a place", () => {
    const announced = payload();
    const scan = (time: string, description: string, location?: Record<string, string>) => ({ date: '2026-01-01', time, key: { EN: { description } }, ...(location ? { location } : {}) });
    announced.items[0].events = [
      scan('20:39', 'Departure to country of destination'),
      scan('13:25', 'Arrival at international depot', { countryCode: 'BE' }),
      // A facility abroad keeps the feed's wall clock, which the announcement reads on Brussels time.
      scan('13:25', 'Arrival at facilities', { locationName: 'Example', countryCode: 'NL' }),
      scan('13:25', 'Item is announced / Landmark Global (bpost) received the information', { countryCode: 'BE' }),
    ];
    const events = parseBpost(announced, NUMBER).events ?? [];
    expect(events.map((event) => [event.stage, event.stage_source ?? ''])).toEqual([
      ['in_transit', ''], ['registered', 'none'], ['registered', 'none'], ['registered', '']]);
    expect(events.slice(1, 3).some((event) => event.location)).toBe(false);
    // Alone, the arrival heads nothing: the parcel is announced.
    announced.items[0].events.shift();
    expect(parseBpost(announced, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it("keeps a parcel delivered abroad delivered under the post there's later sorting, which comes as a return label's", () => {
    const abroad = payload();
    const scan = (date: string, description: string) => ({ date, time: '10:00', location: { locationName: 'Example', countryCode: 'CO' }, key: { EN: { description } } });
    const sorted = 'The return item has been sorted and will be made available for the sender';
    Object.assign(abroad.items[0], { receiver: { countryCode: 'CO' }, events: [scan('2026-01-20', sorted), scan('2026-01-05', 'Item delivered'), scan('2026-01-04', sorted)] });
    expect(parseBpost(abroad, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Item delivered',
      events: [{ stage: 'delivered', stage_source: 'none' }, { stage: 'delivered' }, { stage: 'in_transit' }] });
    // Another scan after the delivery speaks for itself.
    abroad.items[0].events.unshift(scan('2026-01-21', 'Item has passed a checkpoint'));
    expect(parseBpost(abroad, NUMBER)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('keeps pickup availability, unrecognized scans and return delivery distinct', () => {
    const pickup = payload(); pickup.items[0].events.shift();
    expect(parseBpost(pickup, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: POINT });
    // Until when it waits there, which a collected parcel no longer has.
    pickup.items[0].latestAvailableTime = { day: '2026-01-16', time: '18:00' };
    expect(parseBpost(pickup, NUMBER).pickup_deadline).toBe('2026-01-16');
    const collected = payload(); collected.items[0].latestAvailableTime = pickup.items[0].latestAvailableTime;
    expect(parseBpost(collected, NUMBER)).not.toHaveProperty('pickup_deadline');
    // The point's code and the sender's fields are never read.
    expect(JSON.stringify(parseBpost(pickup, NUMBER))).not.toMatch(/PRIVATE/);
    const unknown = payload(); unknown.items[0].events[0].key.EN.description = 'Delivery expected';
    expect(parseBpost(unknown, NUMBER).status).toBe('unknown');
    expect(parseBpost(unknown, NUMBER).events?.[0]).not.toHaveProperty('stage');
    const returned = payload(); returned.items[0].retourOrBackToSender = true;
    expect(() => parseBpost(returned, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    returned.items[0].activeStep.knownProcessStep = 'DELIVERED_TO_SENDER';
    expect(parseBpost(returned, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(parseBpost(returned, NUMBER)).not.toHaveProperty('pickup_point');
    expect(parseBpost(returned, NUMBER).events?.[0]).toMatchObject({ provider_leg: 'return', stage: 'returned' });
    // Never collected at the point abroad its "Item delivered" names, and on its way back.
    returned.items[0].activeStep.knownProcessStep = 'RETURN_TO_SENDER_INTERNATIONAL';
    const last = returned.items[0].events[0];
    returned.items[0].events.unshift({ ...last, date: '2026-01-30', key: { ...last.key, EN: { ...last.key.EN, description: 'The item is not collected by the addressee' } } });
    const uncollected = parseBpost(returned, NUMBER);
    expect(uncollected).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'The item is not collected by the addressee' });
    expect(uncollected.events!.slice(0, 2).map((event) => event.stage)).toEqual(['exception', 'ready_for_pickup']);
    expect(uncollected).not.toHaveProperty('delivered_at');
    // The scans after it are its way back.
    returned.items[0].events.unshift({ ...last, date: '2026-01-31', key: { ...last.key, EN: { ...last.key.EN, description: 'Arrival at international depot' } } });
    expect(parseBpost(returned, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Arrival at international depot' });
    expect(parseBpost(returned, NUMBER).events!.slice(0, 3).map((event) => event.stage)).toEqual(['exception', 'exception', 'ready_for_pickup']);
    expect(parseBpost(returned, NUMBER).events!.slice(0, 3).map((event) => event.return_state)).toEqual(['under_way', undefined, undefined]);
    // The post abroad can say so as it sends the item back to Landmark Global.
    returned.items[0].events.splice(0, 2, { ...last, date: '2026-01-30', key: { ...last.key, EN: { ...last.key.EN, description: 'Returned to Landmark Global (bpost), item unclaimed by addressee' } } });
    const unclaimed = parseBpost(returned, NUMBER);
    expect(unclaimed).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(unclaimed.events!.slice(0, 2).map((event) => event.stage)).toEqual(['exception', 'ready_for_pickup']);
    expect(unclaimed).not.toHaveProperty('delivered_at');
    expect(classifyBpostStatus('Item available at Pick-up point')?.stage).toBe('ready_for_pickup');
    // The clerk keying the item in at a post office counter is the sender's drop-off there.
    expect(classifyBpostStatus('Item information registered manually at the counter')).toEqual({ status: 'in_transit', stage: 'accepted' });
    // A parcel posted abroad passes these before and after bpost's own scans.
    for (const wording of ['Arrival at facilities', 'Item has passed a checkpoint']) expect(classifyBpostStatus(wording)?.stage).toBe('in_transit');
    // A return label's parcel on its way to the shop that issued it, which bpost calls the sender.
    expect(classifyBpostStatus('The return item has been sorted and will be made available for the sender')?.stage).toBe('in_transit');
    // Mail from abroad waits for customs at the international depot, then leaves it for the letterbox.
    expect(classifyBpostStatus('Awaiting presentation to Customs')?.stage).toBe('customs');
    for (const wording of ['No extra costs', 'Departure to distribution network']) expect(classifyBpostStatus(wording)?.stage).toBe('in_transit');
    expect(classifyBpostStatus('Item delivered in mailbox')).toEqual({ status: 'delivered', stage: 'delivered' });
    expect(classifyBpostStatus('Item delivered at safeplace')).toEqual({ status: 'delivered', stage: 'delivered' });
    // A partner abroad that could not deliver, then its notice to the addressee, and a round that found nobody to take the item.
    for (const wording of ['Out for delivery - delivery not possible', 'Shipment presented without success. Addressee is informed.', 'Neighbour not at home']) {
      expect(classifyBpostStatus(wording)?.stage).toBe('failed_attempt');
    }
    // An item the distribution center cannot put on a round for missing information is held, not moving.
    const held = payload();
    held.items[0].events[0].key.EN.description = "Item arrived at the distribution center - Item can't be assigned to a delivery round - missing information";
    expect(parseBpost(held, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseBpost(held, NUMBER).events?.[0]).toMatchObject({ stage: 'exception' });
    // A round that stopped before the item, a delay on bpost's side, then the next delivery day set.
    expect(classifyBpostStatus('Delivery interrupted due to unforeseen circumstances')).toEqual({ status: 'exception', stage: 'exception' });
    expect(classifyBpostStatus('New delivery scheduled')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // An address the post abroad could not deliver to, and the item it sent back for it.
    expect(classifyBpostStatus('Irregularity item : problem address')?.stage).toBe('exception');
    expect(classifyBpostStatus('Returned to Landmark Global (bpost), Incorrect / illegible / incomplete address')?.stage).toBe('exception');
    for (const wording of ['__proto__', 'constructor', 'Delivery expected']) expect(classifyBpostStatus(wording)).toBeUndefined();
  });

  it('follows an item the post abroad returned to Landmark Global until its sender has it', () => {
    const back = payload(); const rows = back.items[0].events; const last = rows.shift();
    const next = (date: string, description: string) => {
      rows.unshift({ ...last, date, key: { ...last.key, EN: { ...last.key.EN, description } } });
      return parseBpost(back, NUMBER);
    };
    const start = next('2026-01-30', 'Returned to Landmark Global (bpost) - addressee moved');
    expect(start).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(start.events![0]).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    expect(next('2026-01-31', 'Your item has been sorted')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    const arrived = next('2026-02-01', 'Item delivered');
    expect(arrived).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(arrived).not.toHaveProperty('delivered_at');
    expect(arrived.events!.slice(0, 4).map(({ stage, return_state }) => [stage, return_state]))
      .toEqual([['returned', undefined], ['exception', 'under_way'], ['exception', 'under_way'], ['ready_for_pickup', undefined]]);
  });

  it('names the locker bpost leaves as a placeholder in its wording, as its tracker does', () => {
    const locker = payload(); locker.items[0].events.shift();
    locker.items[0].events.shift();
    locker.items[0].events[0].key.EN.description = "Item on it's way to {{bboxRebrand}}";
    locker.items[0].bboxRebrandCategory = 'bbox';
    expect(parseBpost(locker, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: "Item on it's way to bbox locker" });
    locker.items[0].bboxRebrandCategory = 'parcelLocker';
    expect(parseBpost(locker, NUMBER).events?.[0]).toMatchObject({ description: "Item on it's way to Parcel Locker", stage: 'in_transit' });
    delete locker.items[0].bboxRebrandCategory;
    expect(parseBpost(locker, NUMBER).events?.[0]).toMatchObject({ description: "Item on it's way to parcel locker", stage: 'in_transit' });
    // An out-of-order locker sends the item to a pick-up point the next working day.
    locker.items[0].events[0].key.EN.description = '{{bboxRebrand}} defect : delivery next working day to a Pick-up point';
    for (const category of ['bbox', 'parcelLocker', undefined]) {
      locker.items[0].bboxRebrandCategory = category;
      expect(parseBpost(locker, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'bpost', description: 'bbox locker defect : delivery next working day to a Pick-up point' }))
      .toMatchObject({ stage: 'in_transit' });
    // Nor can a locker the recipient chose take it: it goes to another pick-up point, still on its way.
    locker.items[0].events[0].key.EN.description = "Delivery impossible in chosen {{bboxRebrand}} - On it's way to another Pick-up point";
    for (const category of ['bbox', 'parcelLocker', undefined]) {
      locker.items[0].bboxRebrandCategory = category;
      expect(parseBpost(locker, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'bpost', description: "Delivery impossible in chosen bbox locker - On it's way to another Pick-up point" }))
      .toMatchObject({ stage: 'in_transit' });
    locker.items[0].events[0].key.EN.description = 'Item available at the {{bboxRebrand}}';
    for (const [category, name] of [['bbox', 'bbox locker'], ['parcelLocker', 'Parcel Locker'], [undefined, 'parcel locker']] as const) {
      locker.items[0].bboxRebrandCategory = category;
      expect(parseBpost(locker, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup',
        last_status_text: `Item available at the ${name}` });
    }
  });

  it('keeps the pickup point after collection there, never after a door delivery or in transit', () => {
    for (const step of ['PICKED_UP_IN_POST_POINT', 'PICKED_UP_IN_KARIBOO_POINT', 'PICKED_UP_IN_PARCEL_LOCKER',
      'PICKED_UP_IN_SHOP', 'PICKED_UP_IN_PICKUP_POINT_INTERNATIONAL']) {
      const value = payload(); value.items[0].activeStep.knownProcessStep = step;
      expect(parseBpost(value, NUMBER).pickup_point, step).toBe(POINT);
    }
    for (const activeStep of [{ name: 'delivered', knownProcessStep: 'DELIVERED_AT_HOME' },
      { name: 'delivered', knownProcessStep: 'DELIVERED_AT_NEIGHBOUR' }, { name: 'delivered' }, null]) {
      const value = payload(); value.items[0].activeStep = activeStep;
      expect(parseBpost(value, NUMBER)).toMatchObject({ current_stage: 'delivered' });
      expect(parseBpost(value, NUMBER)).not.toHaveProperty('pickup_point');
    }
    // bpost's step alone is no collection: the newest scan must be the delivery.
    const transit = payload(); transit.items[0].events.splice(0, 2);
    expect(parseBpost(transit, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(parseBpost(transit, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it('lays out the point as name, street and number, then postcode and town, in one language', () => {
    const point = () => { const value = payload(); return [value, value.items[0].deliveryPoint] as const; };
    let [value, deliveryPoint] = point();
    delete deliveryPoint.street.en;
    expect(parseBpost(value, NUMBER).pickup_point).toBe('Example Post Point\nRue Exemple 1\n1000 Ville Exemple');
    [value, deliveryPoint] = point();
    delete deliveryPoint.name.en; delete deliveryPoint.streetNumber.en; delete deliveryPoint.postcode.en;
    expect(parseBpost(value, NUMBER).pickup_point).toBe('Point Poste Exemple\nExample Street 1\n1000 Example Town');
    [value, deliveryPoint] = point();
    deliveryPoint.streetNumber = {}; deliveryPoint.postcode = null;
    expect(parseBpost(value, NUMBER).pickup_point).toBe('Example Post Point\nExample Street\nExample Town');
    for (const field of ['street', 'municipality']) {
      [value, deliveryPoint] = point(); deliveryPoint[field] = { en: ' ' };
      expect(parseBpost(value, NUMBER).pickup_point, field).toBe('Example Post Point');
    }
    // Street and town in no common language: the name alone.
    [value, deliveryPoint] = point(); deliveryPoint.street = { fr: 'Rue Exemple' }; deliveryPoint.municipality = { nl: 'Voorbeeldstad' };
    expect(parseBpost(value, NUMBER).pickup_point).toBe('Example Post Point');
    [value, deliveryPoint] = point(); deliveryPoint.name = 'Example Post Point';
    expect(parseBpost(value, NUMBER)).not.toHaveProperty('pickup_point');
    [value] = point(); value.items[0].deliveryPoint = 'Example Post Point';
    expect(parseBpost(value, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it('reads the destination country code and another S10 number the sender printed', () => {
    for (const [countryCode, expected] of [['fr', 'FR'], ['Belgium', undefined], ['B', undefined], [56, undefined]] as const) {
      const value = payload(); value.items[0].receiver.countryCode = countryCode;
      expect(parseBpost(value, NUMBER).destination_country).toBe(expected);
    }
    // On its way back bpost names the sender as the receiver.
    const back = payload(); back.items[0].retourOrBackToSender = true; back.items[0].activeStep.knownProcessStep = 'DELIVERED_TO_SENDER';
    back.items[0].receiver = { countryCode: 'BE', name: 'Sample Shop' }; back.items[0].sender = { countryCode: 'NL' };
    expect(parseBpost(back, NUMBER).destination_country).toBe('NL');
    expect(parseBpost(back, NUMBER)).not.toHaveProperty('receiver_name');
    const s10 = payload(); s10.items[0].senderBarcode = 'CB123456785FR';
    expect(parseBpost(s10, NUMBER).international_tracking_number).toBe('CB123456785FR');
    s10.items[0].senderBarcode = 'CB123456784FR';
    expect(parseBpost(s10, NUMBER)).not.toHaveProperty('international_tracking_number');
    const same = payload();
    Object.assign(same.items[0], { itemCode: 'CB123456785BE', searchCode: 'CB123456785BE', senderBarcode: 'CB123456785BE' });
    expect(parseBpost(same, 'CB123456785BE')).not.toHaveProperty('international_tracking_number');
  });

  it('tells when the point is open while the parcel waits there', () => {
    const readAt = new Date('2026-01-05T09:00:00Z');
    const hours = (openingSchedules: unknown, collected = false) => {
      const value = payload();
      if (!collected) value.items[0].events.shift();
      value.items[0].deliveryPoint.openingSchedules = openingSchedules;
      return normalizeCarrierResult(parseBpost(value, NUMBER, readAt)).pickup_hours;
    };
    const week = [{ dayOfTheWeek: 'MONDAY', openingHours: [{ open: '09:00', close: '12:00' }, { open: '13:30', close: '18:00' }] },
      { dayOfTheWeek: 'SATURDAY', openingHours: [{ open: '09:00', close: '12:30' }] }, { dayOfTheWeek: 'SUNDAY', openingHours: '' }];
    expect(hours(week)).toEqual({ time_zone: 'Europe/Brussels', read_at: '2026-01-05T09:00:00Z',
      week: [[['09:00', '12:00'], ['13:30', '18:00']], null, null, null, null, [['09:00', '12:30']], []] });
    expect(hours(week, true)).toBeUndefined();
    for (const none of [undefined, null, 'MONDAY', [], [null], [week[2]], [{ dayOfTheWeek: 1, openingHours: {} }],
      [{ dayOfTheWeek: 'MONDAY', openingHours: [null] }]]) expect(hours(none)).toBeUndefined();
  });

  it('says that the parcel asks for a signature until it is delivered', () => {
    const waiting = payload(); waiting.items[0].events.shift(); waiting.items[0].signatureRequired = true;
    expect(normalizeCarrierResult(parseBpost(waiting, NUMBER))).toMatchObject({ current_stage: 'ready_for_pickup', signature_required: true });
    for (const value of [false, null, 'true', {}]) {
      waiting.items[0].signatureRequired = value;
      expect(parseBpost(waiting, NUMBER)).not.toHaveProperty('signature_required');
    }
    const delivered = payload(); delivered.items[0].signatureRequired = true;
    expect(parseBpost(delivered, NUMBER)).not.toHaveProperty('signature_required');
  });

  it("names the service, the partner that delivers and, asked by the sender's barcode, bpost's own", () => {
    expect(handedOver()).toMatchObject({ service_name: 'International Business', delivery_carrier: 'dhl-ecommerce-nl' });
    for (const field of ['canonical_tracking_number', 'delivery_tracking_number']) expect(handedOver()).not.toHaveProperty(field);
    expect(handedOver(OTHER)).toMatchObject({ canonical_tracking_number: 'CD123456785BE', delivery_carrier: 'dhl-ecommerce-nl',
      delivery_tracking_number: 'CD123456785BE' });
    expect(handedOver(undefined, { productName: '{{bboxRebrand}} international', bboxRebrandCategory: 'bbox' }).service_name).toBe('bbox locker international');
    // bpost's own delivery, under its former parcel brand, and a partner without its page.
    for (const changes of [{ partnerName: 'Bpack', partnerDeliveryTrackingUrl: 'https://track.bpost.cloud/btr/web/#/search?itemCode=CD123456785BE' },
      { partnerDeliveryTrackingUrl: null }]) expect(handedOver(undefined, changes)).not.toHaveProperty('delivery_carrier');
    expect(handedOver(undefined, { productName: null })).not.toHaveProperty('service_name');
  });

  it("reads the delivery day, slot or pick-up day bpost's tracker shows, while the parcel is on its way", () => {
    const estimate = (step: string, changes: Record<string, unknown>, scans = 3) => {
      const value = payload(); value.items[0].events.splice(0, 5 - scans);
      Object.assign(value.items[0], { activeStep: { knownProcessStep: step }, ...changes });
      const { expected_delivery: until, expected_delivery_from: from } = parseBpost(value, NUMBER);
      return [from, until];
    };
    const range = { day: '2026-01-05', day2: '2026-01-07', time1: '10:15', time2: '12:15' };
    expect(estimate('ON_THE_WAY_TO_YOU', { expectedDeliveryTimeRange: range })).toEqual([undefined, '2026-01-05 10:15–12:15']);
    expect(estimate('PROCESSING', { expectedDeliveryTimeRange: { day: '2026-01-05' } })).toEqual([undefined, '2026-01-05']);
    expect(estimate('IN_PREPARATION', { expectedDeliveryTimeRange: range }, 1)).toEqual(['2026-01-05', '2026-01-07']);
    expect(estimate('ON_THE_WAY_TO_POST_POINT', { expectedDeliveryTimeRange: range, earliestAvailableTime: { day: '2026-01-06', time: '14:00' } }))
      .toEqual([undefined, '2026-01-06 14:00']);
    expect(estimate('PROCESSING', { processOverview: { activeStepTextKey: 'PROCESSING_PARCEL_LOCKER' }, earliestAvailableTime: { day: '2026-01-06' } }))
      .toEqual([undefined, '2026-01-06']);
    for (const none of [undefined, null, {}, { day: '' }, { day: '05/01/2026' }]) {
      expect(estimate('PROCESSING', { expectedDeliveryTimeRange: none })).toEqual([undefined, null]);
    }
    // The day it planned says nothing once the parcel waits, is delivered or goes back.
    for (const scans of [4, 5]) expect(estimate('PROCESSING', { expectedDeliveryTimeRange: range }, scans)).toEqual([undefined, null]);
    expect(estimate('PROCESSING', { expectedDeliveryTimeRange: range, retourOrBackToSender: true })).toEqual([undefined, null]);
  });

  it('reads the delivery time on Brussels time, only for a delivered receiver in Belgium', () => {
    const summer = payload(); summer.items[0].actualDeliveryTime = { day: '2026-07-01', time: '14:11:05' };
    expect(parseBpost(summer, NUMBER).delivered_at).toBe('2026-07-01T14:11:05+02:00');
    for (const actualDeliveryTime of [undefined, null, '2026-07-01 14:11', { day: '2026-02-30', time: '12:00' },
      { day: '2026-07-01', time: '25:00' }, { day: '01/07/2026', time: '12:00' }, { day: '2026-07-01' }]) {
      const value = payload(); value.items[0].actualDeliveryTime = actualDeliveryTime;
      expect(parseBpost(value, NUMBER)).not.toHaveProperty('delivered_at');
    }
    // Abroad, bpost's clock may belong to another zone or partner.
    for (const countryCode of ['FR', '', undefined]) {
      const value = payload(); value.items[0].receiver.countryCode = countryCode;
      expect(parseBpost(value, NUMBER)).not.toHaveProperty('delivered_at');
    }
    const waiting = payload(); waiting.items[0].events.shift();
    expect(parseBpost(waiting, NUMBER)).not.toHaveProperty('delivered_at');
    const returned = payload(); returned.items[0].retourOrBackToSender = true;
    returned.items[0].activeStep.knownProcessStep = 'DELIVERED_TO_SENDER';
    expect(parseBpost(returned, NUMBER)).not.toHaveProperty('delivered_at');
  });

  it('notes where the words of a delivery say the parcel was left', () => {
    const left = (description: string, scans = 5) => {
      const value = payload(); value.items[0].events.splice(0, 5 - scans);
      value.items[0].events[0].key.EN.description = description;
      value.items[0].receiver.address = 'Sample Lane 2, 1000 Example Town';
      return parseBpost(value, NUMBER);
    };
    for (const [description, note] of [['Item delivered in mailbox', 'mailbox'], ['Item delivered at safeplace', 'safeplace'],
      ['Your parcel was delivered at a safe place. You can find all delivery details in your mailbox.', 'safe place'],
      ['Your parcel was delivered at one of your neighbours. You can find all delivery details in your mailbox.', 'one of your neighbours']] as const) {
      expect(left(description)).toMatchObject({ current_stage: 'delivered', last_status_text: description, delivery_note: note });
      for (const detail of ['Jane Example', 'Sample Lane 2', note]) expect(viewerText(left(description))).not.toContain(detail);
    }
    for (const description of ['Item delivered', 'Neighbour not at home']) expect(left(description), description).not.toHaveProperty('delivery_note');
  });

  it('keeps only explicitly labelled positive measurements', () => {
    for (const weightInGrams of [0, -1, '320', null, Infinity]) {
      const value = payload(); value.items[0].weightInGrams = weightInGrams;
      expect(parseBpost(value, NUMBER)).not.toHaveProperty('weight_kg');
    }
    for (const dimensionsInCm of ['26 x 7 x 38', '0cm x 7cm x 38cm', '26in x 7in x 38in', '']) {
      const value = payload(); value.items[0].dimensionsInCm = dimensionsInCm;
      expect(parseBpost(value, NUMBER)).not.toHaveProperty('dimensions_text');
    }
  });
});

describe('bpost anonymous batch request', () => {
  it('recognizes matching history and explicit absence while preserving lookup failures', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!('123')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(payload())));
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-01-04T11:00:00.000Z', finished: true });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'NO_DATA_FOUND' })));
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: false });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'INVALID_POSTAL_CODE' })));
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ...payload(), items: [] })));
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('sends one bounded request without postcode, session or authentication', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.track({ number: '000000 000000 000000 000001' })).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://track.bpost.cloud/track/items');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ barcodes: [NUMBER] }), cache: 'no-store', redirect: 'error' });
    const headers = new Headers(init?.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.has('Cookie')).toBe(false);
    expect(headers.has('Authorization')).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(normalizeBpostNumber('rr 000000005 be')).toBe('RR000000005BE');
  });

  it('takes bpost\'s JJBE licence plate and no other licence plate', () => {
    expect(normalizeBpostNumber('jjbe a99 0000000000000001')).toBe('JJBEA990000000000000001');
    // The 27-character parcel form bpost's barcode page lists.
    expect(normalizeBpostNumber('JJBEA0000000000000000000001')).toBe('JJBEA0000000000000000000001');
    for (const other of ['JJBEA99000000000000001', 'JJBEAB90000000000000001', 'JJBEA000000000000000000001', 'JJBEA00000000000000000000001',
      'JJFI61234500000000001', 'JJD0000000000000000000']) {
      expect(() => normalizeBpostNumber(other)).toThrow('bpost requires');
    }
  });

  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s distinct from a parcel negative', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('failure', { status: Number(status) }));
    await expect(new BpostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('rejects unsupported inputs before I/O, propagates cancellation and bounds response size', async () => {
    const unused = vi.fn<typeof fetch>();
    for (const invalid of ['123', 'RR000000006BE', `${NUMBER}&postalCode=1234`]) {
      await expect(new BpostTracker({ fetcher: unused }).fetch(invalid)).rejects.toThrow(InvalidInputError);
    }
    await expect(new BpostTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new BpostTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const invalidJson = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Unavailable</html>'));
    await expect(new BpostTracker({ fetcher: invalidJson }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});
