import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusMapAnswer } from '../../app.js';
import { adapter, BringTracker } from './adapter.js';
import { normalizeBringNumber, parseBring } from './parser.js';
import { decodePageStream } from './page.js';
import { bringStatus } from './status.js';
import { bringUnit, bringUnits } from './units.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { bringConsignmentPage, bringPageStream } from '../../testing/bringPage.js';

const NUMBER = '00000000000000001';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const payload = () => structuredClone(fixture);
const parcel = (value: ReturnType<typeof payload>) => value.consignmentWithDomainAsync.packageSet[0];
const latest = (value: ReturnType<typeof payload>, changes: Record<string, unknown>) => {
  Object.assign(parcel(value).eventSet[0], changes);
  Object.assign(parcel(value).domain.latestSignificantEvent, changes);
};

/** The fixture parcel still on its way, with an estimate the portal says is available. */
const travelling = (eta: unknown = { status: 'AVAILABLE', dateOfEstimatedDeliveryIso: '2026-01-08' }) => {
  const value = payload(); parcel(value).eventSet.shift(); parcel(value).eventSet.shift();
  parcel(value).eventSet.shift(); Object.assign(parcel(value).domain, { currentStatus: 'EN_ROUTE', eta,
    latestSignificantEvent: { ...parcel(value).eventSet[0] } });
  return parseBring(value, NUMBER);
};
/** The fixture parcel waiting at its pickup point. */
const waiting = (pickup: Record<string, unknown> = { expectedPickupUnitName: 'Example Kiosk' }) => {
  const value = payload(); parcel(value).eventSet.splice(0, 2); Object.assign(parcel(value), pickup);
  Object.assign(parcel(value).domain, { currentStatus: 'READY_FOR_PICKUP', eta: { status: 'AVAILABLE', dateOfEstimatedDeliveryIso: '2026-01-08' },
    deliveryType: { type: 'pickup-point', pickupPointInfo: { expectedPickupUnitName: 'Example Locker' } },
    latestSignificantEvent: { ...parcel(value).eventSet[0] } });
  return parseBring(value, NUMBER);
};

const PAGE_NOT_FOUND = '[{"_1":2},"routes/$sporing.$trackingNumber",{"_3":4},"error",["ErrorResponse",5,6,7],"NOT_FOUND",404,""]';
const pageUrl = (number: string, host = 'sporing.bring.no') => `https://${host}/sporing/${number}.data?lang=en&_routes=routes%2F%24sporing.%24trackingNumber`;
/** The tracking page's stream for one consignment. */
const pageOf = (value: ReturnType<typeof payload>) => new Response(bringConsignmentPage(NUMBER, value));
const notFound = () => new Response(PAGE_NOT_FOUND, { status: 404, headers: { 'Content-Type': 'text/x-script; charset=utf-8' } });

describe('Bring consumer parcel projection', () => {
  it('binds both consignment and S10 queries, preserves units, and reads the recipient', () => {
    const result = normalizeCarrierResult(parseBring(payload(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-06T12:00:00+01:00',
      delivered_at: '2026-01-06T12:00:00+01:00', expected_delivery: null, weight_kg: 0.5, dimensions_text: '20 × 15 × 4 cm',
      sender_name: 'Example Shop AS', destination_country: 'NO', service_name: 'Home Delivery Parcel',
      receiver_name: 'Jane Example', receiver_address: '1 Example Street\n9999 EXAMPLE CITY' });
    expect(result).not.toHaveProperty('pickup_point'); expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'ready_for_pickup', 'accepted', 'registered']);
    expect(normalizeCarrierResult(parseBring(payload(), 'RR000000005NO')).events).toEqual(result.events);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|pickup.code/);
    const declared = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    const evidence: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.[0]?.location),
      delivered_at: Boolean(result.delivered_at), weight: Boolean(result.weight_kg), dimensions: Boolean(result.dimensions_text),
      sender_name: Boolean(result.sender_name), pickup_point: Boolean(waiting().pickup_point), eta: Boolean(travelling().expected_delivery),
      pickup_deadline: Boolean(waiting({ dateOfReturnIso: '2026-01-15' }).pickup_deadline),
      service_name: Boolean(result.service_name), opening_hours: Boolean([...bringUnits({ units: [{ attributes: { enhetsnr: '1', besoksadresse: 'A', besoksadresse_poststed: 'B',
        apningstider: [{ type: 1000, perDay: { monday: { content: 'open24H' } } }] } }] }).values()][0]?.week) };
    for (const capability of declared.capabilities) expect(evidence[capability], capability).toBe(true);
  });

  it('rejects wrong identities, unbound aliases, unknown brands and multiple pieces', () => {
    const wrong = payload(); wrong.consignmentWithDomainAsync.consignmentId = '00000000000000002';
    const unknown = payload(); parcel(unknown).brand = 'UNDEFINED';
    const malformed = payload(); parcel(malformed).brand = ['POSTEN'];
    for (const value of [wrong, unknown, malformed]) expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const change of [{ numberOfConsignmentItems: 2 }, { packageSet: [] }, { domain: { isMultiParcel: true } }]) {
      const value = payload(); Object.assign(value.consignmentWithDomainAsync, change);
      expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const duplicate = payload(); duplicate.consignmentWithDomainAsync.packageSet.push(parcel(duplicate));
    expect(() => parseBring(duplicate, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps notifications in history while current progress follows the significant scan', () => {
    const value = payload(); parcel(value).eventSet.unshift({ status: 'NOTIFICATION_SENT', description: 'PRIVATE phone',
      dateIso: '2026-01-07T12:00:00+01:00', insignificant: true, lmEventCode: 'N', city: '' });
    const result = parseBring(value, NUMBER);
    expect(result.last_update).toBe('2026-01-06T12:00:00+01:00'); expect(result.status).toBe('delivered');
    expect(result.events?.[0]).toMatchObject({ provider_code: 'NOTIFICATION_SENT', description: 'Notification sent' });
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('requires the selected current scan to match the summary and rejects terminal conflicts', () => {
    for (const changes of [{ status: 'IN_TRANSIT' }, { dateIso: '2026-01-07T12:00:00+01:00' },
      { city: 'Other City' }, { insignificant: true }, { lmEventCode: 'X' }]) {
      const value = payload(); Object.assign(parcel(value).domain.latestSignificantEvent, changes);
      expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const value = payload(); parcel(value).domain.currentStatus = 'EN_ROUTE';
    expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    latest(value, { status: 'IN_TRANSIT' }); parcel(value).domain.currentStatus = 'DELIVERED';
    expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('distinguishes return transport and returned delivery without trusting a return flag alone', () => {
    const value = payload(); latest(value, { status: 'RETURN' }); parcel(value).domain.currentStatus = 'EN_ROUTE_RETURN';
    parcel(value).domain.returnData.isReturned = true;
    expect(parseBring(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseBring(value, NUMBER)).not.toHaveProperty('delivered_at');
    // A round after it takes the parcel to its sender.
    const round = structuredClone(value); latest(round, { status: 'TRANSPORT_TO_RECIPIENT' });
    parcel(round).eventSet.splice(1, 0, { ...parcel(value).eventSet[0] });
    expect(parseBring(round, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(parseBring(round, NUMBER).events?.slice(0, 2).map((event) => event.stage)).toEqual(['exception', 'exception']);
    latest(value, { status: 'DELIVERED_SENDER' }); parcel(value).domain.currentStatus = 'DELIVERED_RETURN';
    expect(parseBring(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(parseBring(value, NUMBER).events?.[0]).toMatchObject({ provider_leg: 'return', stage: 'returned' });
    expect(parseBring(value, NUMBER).events?.[1]).not.toHaveProperty('provider_leg');
    // A return called off ends at the recipient, whose delivery has its own status.
    const kept = structuredClone(round); latest(kept, { status: 'DELIVERED' }); parcel(kept).domain.currentStatus = 'DELIVERED';
    expect(parseBring(kept, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseBring(kept, NUMBER).events?.[0]).not.toHaveProperty('provider_leg');
  });

  it.each(['2026-02-30T12:00:00+01:00', '2026-01-06T24:00:00Z', '2026-01-06T12:00:00+02:99',
    '2026-01-06T12:00:00+15:00', '', null])('preserves an unresolved current clock %s', dateIso => {
    const value = payload(); latest(value, { dateIso });
    const result = parseBring(value, NUMBER);
    expect(result.status).toBe('delivered'); expect(result.last_update).toBeNull(); expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.[0]).not.toHaveProperty('time');
    if (dateIso) expect(result.events?.[0]).toMatchObject({ provider_time_text: dateIso });
  });

  it('retains offsetless clocks, unmapped statuses and exact duplicates safely', () => {
    const value = payload(); latest(value, { dateIso: '2026-01-06T12:00:00' });
    expect(parseBring(value, NUMBER)).toMatchObject({ last_update: null, last_update_local: '2026-01-06T12:00:00.000' });
    latest(value, { status: 'NEW_CODE' }); parcel(value).domain.currentStatus = 'UNKNOWN';
    expect(parseBring(value, NUMBER).status).toBe('unknown'); expect(bringStatus('constructor')).toBeUndefined();
    parcel(value).eventSet.push({ ...parcel(value).eventSet[0], description: 'PRIVATE alternate' });
    expect(parseBring(value, NUMBER).events).toHaveLength(5);
  });

  it('bounds schema and skips invalid measurements without dropping matching history', () => {
    for (const row of [null, {}, { status: 'DELIVERED', dateIso: 123, insignificant: false }]) {
      const value = payload(); parcel(value).eventSet.push(row);
      expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    const value = payload(); parcel(value).eventSet = Array(501).fill(parcel(value).eventSet[0]);
    expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const units = payload(); parcel(units).weightInKgs = '0.5'; parcel(units).lengthInCm = -1;
    expect(parseBring(units, NUMBER)).not.toHaveProperty('weight_kg'); expect(parseBring(units, NUMBER)).not.toHaveProperty('dimensions_text');
    expect(() => parseBring({ errorState: 'NOT_FOUND', error: 'No shipments found' }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });
});

describe('Bring fields, pieces and causes', () => {
  it('reads the estimated day only while the parcel travels and the portal says it is available', () => {
    expect(travelling()).toMatchObject({ status: 'in_transit', current_stage: 'accepted', expected_delivery: '2026-01-08' });
    expect(travelling({ status: 'AVAILABLE', dateOfEstimatedDeliveryIso: '2026-01-09T00:00:00+01:00' }).expected_delivery).toBe('2026-01-09');
    for (const eta of [{ status: 'NOT_AVAILABLE', dateOfEstimatedDeliveryIso: '2026-01-08' }, { status: 'MISSING' },
      { status: 'AVAILABLE', dateOfEstimatedDeliveryIso: '2026-02-30' }, { status: 'AVAILABLE', dateOfEstimatedDeliveryIso: 'soon' }, null]) {
      expect(travelling(eta).expected_delivery).toBeNull();
    }
    expect(waiting().expected_delivery).toBeNull();
    const span = (startTime: unknown, endTime: unknown) => travelling({ status: 'AVAILABLE', dateOfEstimatedDeliveryIso: '2026-01-08',
      estimatedTimeSpanOfDelivery: { startTime, endTime } }).expected_delivery;
    expect(span('09:00', '15:00')).toBe('2026-01-08 09:00–15:00');
    for (const [start, end] of [['09:00', null], [null, null], ['15:00', '09:00'], ['soon', 'later']]) expect(span(start, end)).toBe('2026-01-08');
  });

  it('keeps the day under a deviation on the way, while it is still ahead', () => {
    const deviated = (day: string, change: Record<string, unknown> = {}, before: Record<string, unknown>[] = [], cause = '17') => {
      const value = payload(); parcel(value).eventSet.splice(0, 3);
      const row = { ...parcel(value).eventSet[0], status: 'DEVIATION', description: 'The shipment was sent to the wrong address. It has now been forwarded to the correct address.',
        lmEventCode: 'V', lmCauseCode: cause, dateIso: '2026-01-07T16:09:28+01:00', insignificant: false };
      parcel(value).eventSet.unshift(row, ...before);
      Object.assign(parcel(value).domain, { currentStatus: 'EN_ROUTE', eta: { status: 'AVAILABLE', dateOfEstimatedDeliveryIso: day }, latestSignificantEvent: { ...row }, ...change });
      return parseBring(value, NUMBER);
    };
    expect(deviated('2026-01-08')).toMatchObject({ current_stage: 'exception', expected_delivery: '2026-01-08' });
    expect(deviated('2026-01-06').expected_delivery).toBeNull();
    // A delay is one of them, in transit.
    expect(deviated('2026-01-08', {}, [], '41')).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-08' });
    expect(deviated('2026-01-06', {}, [], '41')).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
    const returned = { ...payload().consignmentWithDomainAsync.packageSet[0].eventSet[3], status: 'RETURN', dateIso: '2026-01-07T12:00:00+01:00' };
    expect(deviated('2026-01-08', {}, [returned]).expected_delivery).toBeNull();
  });

  it('reads the last day to collect while the parcel waits', () => {
    expect(waiting({ dateOfReturnIso: '2026-01-15' })).toMatchObject({ current_stage: 'ready_for_pickup', pickup_deadline: '2026-01-15' });
    expect(waiting({ dateOfReturnIso: '' })).not.toHaveProperty('pickup_deadline');
  });

  it('names the pickup point while the parcel waits there and after it is collected there', () => {
    expect(waiting()).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example Kiosk' });
    expect(waiting({}).pickup_point).toBe('Example Locker');
    expect(travelling()).not.toHaveProperty('pickup_point');

    const collected = () => JSON.parse(readFileSync(new URL('./fixtures/collected.json', import.meta.url), 'utf8'));
    const rows = (value: ReturnType<typeof collected>) => parcel(value).eventSet as Record<string, unknown>[];
    const result = parseBring(collected(), '370000000000000001');
    expect(result).toMatchObject({ status: 'delivered', pickup_point: 'Example Parcel Locker' });
    expect(result.events?.slice(0, 2)).toMatchObject([{ description: 'The shipment has been delivered from a parcel box.', location: '' },
      { description: 'The parcel has arrived at Example Parcel Locker.', location: 'EXAMPLE TOWN' }]);
    expect(result).toMatchObject({ receiver_address: '9999 EXAMPLE TOWN' });
    expect(result).not.toHaveProperty('receiver_name');
    const numeric = collected(); parcel(numeric).expectedPickupUnitId = 100001;
    expect(parseBring(numeric, '370000000000000001').pickup_point).toBe('Example Parcel Locker');
    const noticed = collected(); rows(noticed).splice(1, 0, { ...rows(noticed)[2], status: 'NOTIFICATION_SENT', unitId: '' });
    expect(parseBring(noticed, '370000000000000001').pickup_point).toBe('Example Parcel Locker');
    // Delivered at another unit, taken back out for delivery, or with no pickup unit: no pickup point.
    const elsewhere = collected(); rows(elsewhere)[0]!.unitId = '200001'; parcel(elsewhere).domain.latestSignificantEvent.unitId = '200001';
    const readyElsewhere = collected(); rows(readyElsewhere)[1]!.unitId = '200001';
    const redelivered = collected(); rows(redelivered).splice(1, 0, { ...rows(redelivered)[2], dateIso: '2026-01-06T08:00:00+01:00', unitId: '100001' });
    const unbound = collected(); parcel(unbound).expectedPickupUnitId = null;
    for (const value of [elsewhere, readyElsewhere, redelivered, unbound]) {
      expect(parseBring(value, '370000000000000001')).not.toHaveProperty('pickup_point');
    }
    // Nor does the fixture parcel, delivered to the door after it was ready for pickup.
    expect(parseBring(payload(), NUMBER)).not.toHaveProperty('pickup_point');
  });

  it('gives the point the address its unit has on the national map', async () => {
    const number = '370000000000000001';
    const value = JSON.parse(readFileSync(new URL('./fixtures/collected.json', import.meta.url), 'utf8'));
    // https://www.bring.dk/kort?ID=591167, as the map's list gives it.
    const units = { units: [
      { attributes: { enhetsnr: '591167', navn: 'Spar Blokhus', besoksadresse: 'Torvet 1', besoksadresse_postnr: '9492', besoksadresse_poststed: 'Blokhus' } },
      { attributes: { enhetsnr: '100001', navn: 'Example Parcel Locker', besoksadresse: 'EKSEMPELVEIEN 1', besoksadresse_postnr: '9999', besoksadresse_poststed: 'EXAMPLE TOWN' } },
      { attributes: { enhetsnr: '100002', besoksadresse: '', besoksadresse_postnr: '9999', besoksadresse_poststed: 'EXAMPLE TOWN' } }] };
    expect([...bringUnits(units)].map(([id, { address }]) => [id, address])).toEqual([['591167', 'Torvet 1\n9492 Blokhus'], ['100001', 'EKSEMPELVEIEN 1\n9999 EXAMPLE TOWN']]);
    const serving = (list: () => Response) => vi.fn<typeof fetch>(async url => (String(url).includes('enonicUnits') ? list()
      : new Response(bringConsignmentPage(number, value))));

    const fetcher = serving(() => Response.json(units));
    const tracker = new BringTracker({ fetcher });
    await expect(tracker.fetch(number)).resolves.toMatchObject({ status: 'delivered', pickup_point: 'Example Parcel Locker\nEKSEMPELVEIEN 1\n9999 EXAMPLE TOWN' });
    // The list is kept: a second parcel asks only for its history.
    await tracker.fetch(number);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([pageUrl(number),
      'https://www.bring.no/kart/_/service/no.posten.map/enonicUnits?country=NO', pageUrl(number)]);

    // A list that fails, or lacks the unit, leaves the name and the history.
    for (const list of [() => new Response('Unavailable', { status: 503 }), () => Response.json({ error: 'Not available' }), () => Response.json({ units: [units.units[0]] })]) {
      await expect(new BringTracker({ fetcher: serving(list) }).fetch(number)).resolves.toEqual(parseBring(value, number));
    }
    // So does one still silent as the lookup's time runs out.
    const silent = vi.fn<typeof fetch>(async (url, init) => (String(url).includes('enonicUnits')
      ? new Promise((_, reject) => { init!.signal!.addEventListener('abort', () => { reject(init!.signal!.reason); }); })
      : new Response(bringConsignmentPage(number, value))));
    await expect(new BringTracker({ fetcher: silent }).fetch(number, { budgetMs: 1_200 })).resolves.toEqual(parseBring(value, number));
    expect(silent).toHaveBeenCalledTimes(2);
    // Only a national map's own link names a unit, and by the same id.
    const link = (expectedPickupUnitURL: unknown, expectedPickupUnitId: unknown = '591167') => bringUnit({ expectedPickupUnitId, expectedPickupUnitURL });
    expect(link('https://www.bring.dk/kort?ID=591167')).toEqual({ id: '591167', map: 'www.bring.dk/kort' });
    for (const other of ['https://www.bring.dk/kort?ID=591168', 'https://example.com/kort?ID=591167', '', null]) expect(link(other)).toBeNull();
    expect(link('https://www.bring.dk/kort?ID=591167', null)).toBeNull();
  });

  it('tells when the point a parcel waits at is open, from the same list', async () => {
    const number = '370000000000000001';
    const held = JSON.parse(readFileSync(new URL('./fixtures/collected.json', import.meta.url), 'utf8'));
    (parcel(held).eventSet as unknown[]).shift();
    Object.assign(parcel(held).domain, { currentStatus: 'READY_FOR_PICKUP', latestSignificantEvent: { ...parcel(held).eventSet[0] } });
    const day = (content: string) => ({ content });
    const perDay = { monday: day('08.00–22.00'), tuesday: day('10.00–12.00, 16.00–18.00'), wednesday: day('open24H'), thursday: day('stengt'), saturday: day('18.00–08.00') };
    const unit = (more: object = {}) => ({ units: [{ attributes: { enhetsnr: '100001', besoksadresse: 'EKSEMPELVEIEN 1', besoksadresse_postnr: '9999', besoksadresse_poststed: 'EXAMPLE TOWN',
      apningstider: [{ name: 'openingHoursPostBoxesLabel', type: 2000, perDay: { sunday: day('open24H') } }, { name: 'openingHoursLabel', type: 1000, perDay }], ...more } }] });
    const read = (list: object, value = held) => new BringTracker({ fetcher: vi.fn<typeof fetch>(async url => (String(url).includes('enonicUnits') ? Response.json(list)
      : new Response(bringConsignmentPage(number, value)))) }).fetch(number);
    expect(await read(unit())).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example Parcel Locker\nEKSEMPELVEIEN 1\n9999 EXAMPLE TOWN',
      pickup_hours: { time_zone: 'Europe/Oslo', week: [[['08:00', '22:00']], [['10:00', '12:00'], ['16:00', '18:00']], [['00:00', '24:00']], null, null, null, null] } });
    // Once it was collected the point stays, its hours do not.
    expect(await read(unit(), JSON.parse(readFileSync(new URL('./fixtures/collected.json', import.meta.url), 'utf8')))).not.toHaveProperty('pickup_hours');
    // A unit shut for now, a notice or other hours that count this week, as over Christmas; past ones and those far ahead change nothing.
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 19);
    for (const more of [{ messages: [{ text: 'Example', fromDate: at(-1), toDate: at(3) }] }, { temporaryOpeningHours: [{ validFrom: at(5), validTo: at(9), openingHours: { perDay } }] },
      { messages: [{ text: 'Example' }] }, { openingStatus: 2 }, { apningstider: [] }, { apningstider: null }]) expect(await read(unit(more))).not.toHaveProperty('pickup_hours');
    expect(await read(unit({ openingStatus: 1, messages: [{ fromDate: at(-9), toDate: at(-2) }], temporaryOpeningHours: [{ validFrom: at(30), validTo: at(60) }] }))).toHaveProperty('pickup_hours');
  });

  it('shows Bring\'s sentence where it says who, where or why, and the label elsewhere', () => {
    const result = parseBring(payload(), NUMBER);
    expect(result.last_status_text).toBe('The parcel was handed to Sam Sample.');
    // The sentence that gives a pickup code and those of the earlier scans are not shown.
    expect(result.events?.map(event => event.description)).toEqual(['The parcel was handed to Sam Sample.',
      'The parcel is on its way with our driver.', 'Ready for pickup', 'Handed in', 'Shipment information received']);
    const failed = payload(); parcel(failed).domain.currentStatus = 'EN_ROUTE';
    latest(failed, { status: 'ATTEMPTED_DELIVERY' }); parcel(failed).eventSet[0].description = 'Nobody was home.';
    expect(parseBring(failed, NUMBER)).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Nobody was home.' });
    // A deviation keeps the label that tells its cause.
    latest(failed, { status: 'DEVIATION', lmCauseCode: '28' }); parcel(failed).eventSet[0].description = 'The parcel came in after the deadline.';
    expect(parseBring(failed, NUMBER).events?.[0]).toMatchObject({ stage: 'accepted',
      description: 'Handed in after the deadline (The parcel came in after the deadline)' });
    expect(statusMapAnswer({ carrier: 'bring-posten', providerCode: 'DEVIATION', description: 'Handed in after the deadline (The parcel came in after the deadline)' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    delete parcel(failed).eventSet[0].description;
    expect(parseBring(failed, NUMBER).last_status_text).toBe('Handed in after the deadline');
  });

  it('keeps a letter due in the coming days in transit until the postman takes it', () => {
    const value = payload(); parcel(value).domain.currentStatus = 'EN_ROUTE';
    latest(value, { status: 'TRANSPORT_TO_RECIPIENT', description: 'Your parcel is on its way and will be delivered within the next few days. We’ll notify you when it has been delivered.' });
    const result = parseBring(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events![0]).toMatchObject({ stage: 'in_transit', provider_code: 'TRANSPORT_TO_RECIPIENT' });
    latest(value, { status: 'TRANSPORT_TO_RECIPIENT', description: 'The parcel is now on its way to the delivery address.' });
    expect(parseBring(value, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('leaves out a sender or country the portal does not give', () => {
    const value = payload(); delete value.consignmentWithDomainAsync.senderName; parcel(value).senderName = 'Example Brand AS';
    value.consignmentWithDomainAsync.recipientAddress.countryCode = 'Norway';
    expect(parseBring(value, NUMBER)).toMatchObject({ sender_name: 'Example Brand AS' });
    expect(parseBring(value, NUMBER)).not.toHaveProperty('destination_country');
    delete parcel(value).senderName; expect(parseBring(value, NUMBER)).not.toHaveProperty('sender_name');
  });

  it('follows the piece asked for in a larger consignment, but not the consignment number', () => {
    const value = payload(); const second = structuredClone(parcel(value));
    Object.assign(second, { packageNumber: '370000000000000002', weightInKgs: 2 });
    Object.assign(value.consignmentWithDomainAsync, { numberOfConsignmentItems: 2, domain: { isMultiParcel: true } });
    value.consignmentWithDomainAsync.packageSet.push(second);
    const shipment = { shipment_number: NUMBER, piece_numbers: ['RR000000005NO', '370000000000000002'] };
    expect(normalizeCarrierResult(parseBring(value, '370000000000000002'))).toMatchObject({ status: 'delivered', weight_kg: 2, ...shipment });
    expect(parseBring(value, 'RR000000005NO')).toMatchObject({ weight_kg: 0.5, ...shipment });
    expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    // The sender announced another count than the pieces listed: the piece asked for is still the one named.
    for (const announced of [1, 3]) {
      value.consignmentWithDomainAsync.numberOfConsignmentItems = announced;
      const result = parseBring(value, '370000000000000002');
      expect(result).toMatchObject({ status: 'delivered', weight_kg: 2, shipment_number: NUMBER });
      expect(result.piece_numbers).toEqual(announced === 1 ? shipment.piece_numbers : undefined);
      expect(() => parseBring(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('asks for the parcel number behind an SSCC with its 00 identifier and reports that number', async () => {
    const value = payload(); parcel(value).packageNumber = '370000000000000001';
    expect(normalizeBringNumber('00 370000000000000001')).toBe('370000000000000001');
    expect(parseBring(value, '00370000000000000001')).toMatchObject({ canonical_tracking_number: '370000000000000001' });
    expect(parseBring(value, '370000000000000001')).not.toHaveProperty('canonical_tracking_number');
    const fetcher = vi.fn<typeof fetch>(async () => pageOf(value));
    await new BringTracker({ fetcher }).fetch('00370000000000000001');
    expect(String(fetcher.mock.calls[0]![0])).toBe(pageUrl('370000000000000001'));
  });

  it('matches the summary past a newer delivery change notice, which takes no stage', () => {
    const value = payload(); parcel(value).eventSet.unshift({ status: 'DELIVERY_CHANGED', description: 'Leave it at the front door',
      dateIso: '2026-01-07T12:00:00+01:00', insignificant: false, lmEventCode: 'YG', city: '' });
    const result = parseBring(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: '2026-01-06T12:00:00+01:00' });
    expect(result.events?.[0]).toMatchObject({ provider_code: 'DELIVERY_CHANGED', description: 'Leave it at the front door' });
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('reads deviation causes, customs and missed deliveries', () => {
    const value = payload(); parcel(value).domain.currentStatus = 'EN_ROUTE';
    latest(value, { status: 'DEVIATION', lmCauseCode: '28' });
    expect(parseBring(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'Handed in after the deadline (The parcel was handed to Sam Sample)' });
    latest(value, { status: 'DEVIATION', lmCauseCode: '41' });
    expect(parseBring(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delayed (The parcel was handed to Sam Sample)' });
    // Too late for the day's lorry: it goes with the next one, whatever the cause code.
    const { description } = parcel(value).eventSet[0];
    latest(value, { status: 'DEVIATION', lmCauseCode: '99',
      description: 'Unfortunately, the consignment arrived too late at the terminal for further transportation. Will be forwarded at the earliest opportunity.' });
    const late = parseBring(value, NUMBER);
    expect(late).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'bring-posten', providerCode: 'DEVIATION', description: late.events![0]!.description! })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    latest(value, { status: 'DEVIATION', lmCauseCode: '99', description });
    expect(parseBring(value, NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: 'Delivery exception (The parcel was handed to Sam Sample)' });
    latest(value, { status: 'CUSTOMS', lmCauseCode: '' });
    expect(parseBring(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'customs' });
    latest(value, { status: 'ATTEMPTED_DELIVERY' });
    expect(parseBring(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
  });

  it('reads the sending post\'s scans of an item from abroad on that post\'s clock, before its arrival in Norway', () => {
    const abroad = (number: string, rows: Record<string, unknown>[]) => {
      const value = payload(); parcel(value).packageNumber = number;
      Object.assign(value.consignmentWithDomainAsync, { consignmentId: number, numberOfConsignmentItems: 0 });
      parcel(value).eventSet = rows.map(row => ({ insignificant: false, city: '', ...row }));
      Object.assign(parcel(value).domain, { currentStatus: 'EN_ROUTE', eta: null, latestSignificantEvent: { ...parcel(value).eventSet[0] } });
      return parseBring(value, number);
    };
    // China Post's posting at 20:15+08:00, as Bring gives it.
    const sent = [
      { status: 'INTERNATIONAL', dateIso: '2026-01-03T04:10:00+01:00', lmEventCode: 'C', city: 'SAMPLE EMS' },
      { status: 'CUSTOMS', dateIso: '2026-01-02T22:05:00+01:00', lmEventCode: 'M' },
      { status: 'COLLECTED', dateIso: '2026-01-02T20:15:00+01:00', lmEventCode: 'A' },
    ];
    const arrived = [{ status: 'INTERNATIONAL', dateIso: '2026-01-05T09:30:00+01:00', lmEventCode: 'D', city: 'OSLO' }, ...sent];
    const chinese = abroad('RR000000005CN', arrived);
    expect(chinese.events?.map(event => event.time)).toEqual(['2026-01-05T09:30:00+01:00', '2026-01-03T04:10:00+08:00',
      '2026-01-02T22:05:00+08:00', '2026-01-02T20:15:00+08:00']);
    expect(chinese.events?.[3]).toMatchObject({ local_time: '2026-01-02T20:15:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place' });
    expect(chinese.last_update).toBe('2026-01-05T09:30:00+01:00');
    expect(chinese).not.toHaveProperty('shipment_number');
    // Before it arrives, the summary is the sending post's scan too.
    expect(abroad('RR000000005CN', sent)).toMatchObject({ last_update: '2026-01-03T04:10:00+08:00', last_update_local: '2026-01-03T04:10:00' });
    // A country of several clocks keeps the wall clock alone.
    expect(abroad('RR000000005US', arrived).events?.[3]).toEqual(expect.not.objectContaining({ time: expect.anything() }));
    expect(abroad('RR000000005US', arrived).events?.[3]).toMatchObject({ local_time: '2026-01-02T20:15:00' });
    // Posten's own items, and scans after the arrival, keep the offset Bring gives.
    expect(abroad('RR000000005NO', arrived).events?.map(event => event.time)).toEqual(arrived.map(row => row.dateIso));
    const returned = abroad('RR000000005CN', [{ status: 'INTERNATIONAL', dateIso: '2026-01-09T10:00:00+01:00', lmEventCode: 'C', city: 'OSLO' }, ...arrived]);
    expect(returned.events?.[0]?.time).toBe('2026-01-09T10:00:00+01:00');
  });
});

describe('Bring bounded anonymous retrieval', () => {
  it('uses one GET of the tracking page\'s data route with no credentials', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => pageOf(payload()));
    await expect(new BringTracker({ fetcher }).fetch(NUMBER)).resolves.toEqual(parseBring(payload(), NUMBER));
    expect(fetcher).toHaveBeenCalledOnce(); const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(pageUrl(NUMBER));
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
    expect(new Headers(init?.headers).has('Authorization')).toBe(false); expect(new Headers(init?.headers).has('Cookie')).toBe(false);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])('preserves HTTP %s semantics', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Unavailable', { status: Number(status) }));
    await expect(new BringTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind }); expect(fetcher).toHaveBeenCalledOnce();
  });

  it('marks the portal\'s own not-found answer, which stays inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => notFound());
    await expect(new BringTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(fetcher).toHaveBeenCalledOnce();
    // A 404 names no parcel unless it is the page's own not-found.
    const other = vi.fn<typeof fetch>(async () => new Response(PAGE_NOT_FOUND.replace('NOT_FOUND', 'GONE'), { status: 404 }));
    await expect(new BringTracker({ fetcher: other }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(new BringTracker({ fetcher: other }).fetch(NUMBER)).rejects.not.toMatchObject({ reason: 'portal_not_found' });
    const plain = vi.fn<typeof fetch>(async () => new Response('NOT FOUND', { status: 404 }));
    await expect(new BringTracker({ fetcher: plain }).fetch(NUMBER)).rejects.not.toMatchObject({ reason: 'portal_not_found' });
  });

  it('reads the consignment the tracking page streams, and nothing else as one', async () => {
    // Several consignments under one reference are inconclusive, and a page without the route's data has changed.
    const several = vi.fn<typeof fetch>(async () => new Response(bringPageStream({ data: { _type: 'MULTIPLE_CONSIGNMENTS', consignments: [] } })));
    await expect(new BringTracker({ fetcher: several }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    for (const body of [bringPageStream({ data: { _type: 'OTHER' } }), '{"error":"NOT_FOUND"}', 'NOT FOUND']) {
      const changed = vi.fn<typeof fetch>(async () => new Response(body));
      await expect(new BringTracker({ fetcher: changed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    }
  });

  it('follows the tracking page to Posten\'s own page for the same number', async () => {
    // For some items from abroad that Posten handles, Bring's page answers with a redirect to Posten's page.
    const value = payload();
    const redirect = (target: string) => new Response(`[["SingleFetchRedirect",1],{"_2":3,"_4":5,"_6":7,"_8":9,"_10":7},"redirect",${
      JSON.stringify(target)},"status",302,"revalidate",false,"reload",true,"replace"]`, { status: 202 });
    const fetcher = vi.fn<typeof fetch>(async url => (String(url).startsWith('https://sporing.posten.no/') ? pageOf(value)
      : redirect(`https://sporing.posten.no/sporing/${NUMBER}?lang=en`)));
    await expect(new BringTracker({ fetcher }).fetch(NUMBER)).resolves.toEqual(parseBring(value, NUMBER));
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([pageUrl(NUMBER), pageUrl(NUMBER, 'sporing.posten.no')]);
    // A redirect to another number or site is not followed, and is no changed page.
    for (const target of ['https://sporing.posten.no/sporing/00000000000000002?lang=en', `https://example.com/sporing/${NUMBER}`,
      `http://sporing.posten.no/sporing/${NUMBER}`, '/sporing']) {
      const elsewhere = vi.fn<typeof fetch>(async () => redirect(target));
      await expect(new BringTracker({ fetcher: elsewhere }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
      expect(elsewhere).toHaveBeenCalledOnce();
    }
  });

  it('decodes the tracking page stream within bounds', () => {
    expect(decodePageStream('[{"_1":2,"_3":-5,"_4":5},"a",[6,-7,7],"b","c",["D",0],1,"x"]\nP1:[]')).toEqual(
      { a: [1, undefined, 'x'], b: null, c: { $type: 'D' } });
    for (const stream of ['', '{}', '[]', '[{"_1":5},"a"]', '[{"_1":-9},"a"]', '[{"_1":2},"a",[1.5]]', '[{"_1":0},"a"]', '[{"_9":1},"a"]', '[{"x":1},"a"]', '[[0]]']) {
      expect(() => decodePageStream(stream), stream).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    // A member shared by several objects is read once, and keeps its value in each.
    const shared = `[{"_1":2,"_3":2},"a",{"_4":5},"b","c",1]`;
    expect(decodePageStream(shared)).toEqual({ a: { c: 1 }, b: { c: 1 } });
  });

  it('asks about S10 mail from abroad and recognizes the numbers its lookup takes', async () => {
    // Mail from abroad is its own consignment, which counts no items.
    const value = payload(); parcel(value).packageNumber = 'RR000000005DE';
    Object.assign(value.consignmentWithDomainAsync, { consignmentId: 'RR000000005DE', numberOfConsignmentItems: 0 });
    const other = structuredClone(value); parcel(other).packageNumber = 'RR000000019DE';
    expect(() => parseBring(other, 'RR000000005DE')).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    // Posten's page can name that consignment by a short id of its own, the piece still by the number asked.
    const ownId = structuredClone(value); ownId.consignmentWithDomainAsync.consignmentId = 'AB12C';
    expect(parseBring(ownId, 'RR000000005DE')).toEqual(parseBring(value, 'RR000000005DE'));
    const ownIdOther = structuredClone(other); ownIdOther.consignmentWithDomainAsync.consignmentId = 'AB12C';
    expect(() => parseBring(ownIdOther, 'RR000000005DE')).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    // Before Posten handles it, the page names the item under no brand, with the sending post's scans.
    const unhandled = structuredClone(value); parcel(unhandled).brand = 'UNDEFINED';
    Object.assign(unhandled.consignmentWithDomainAsync, { consignmentId: '70000000000000001', numberOfConsignmentItems: 1 });
    expect(() => parseBring(unhandled, 'RR000000005DE')).toThrowError(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate',
      reason: 'listed', message: expect.stringMatching(/not handled/) }));
    const fetcher = vi.fn<typeof fetch>(async () => pageOf(value));
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(tracker.track({ number: 'RR000000005DE' }, {})).resolves.toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(pageUrl('RR000000005DE'));
    await expect(tracker.recognize!('RR000000005DE', {})).resolves.toMatchObject({ known: true, lastActivityAt: '2026-01-06T11:00:00.000Z' });
    fetcher.mockClear();
    await expect(tracker.recognize!('RR000000004DE', {})).resolves.toEqual({ known: false }); expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockImplementation(async () => notFound());
    await expect(tracker.recognize!('370000000000000001', {})).resolves.toEqual({ known: false });
  });

  it('reads a parcel whose reply names the piece by its sender\'s reference, under the number the page says it is for', async () => {
    const number = 'RR000000005NO'; const reference = '000000000001';
    const reply = (changes: Record<string, unknown> = {}) => {
      const value = payload(); parcel(value).packageNumber = reference;
      Object.assign(value.consignmentWithDomainAsync, { consignmentId: '70000000000000001', numberOfConsignmentItems: 0, senderReference: reference, ...changes });
      return value;
    };
    const ask = (value: ReturnType<typeof payload>, asked = number, said = asked) =>
      new BringTracker({ fetcher: vi.fn<typeof fetch>(async () => new Response(bringConsignmentPage(said, value))) }).fetch(asked);
    const result = await ask(reply());
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events).toEqual(parseBring(payload(), number).events);
    expect(JSON.stringify(result)).not.toContain(reference);
    // Another number on the page, a piece under a number of its own, a counted consignment or a foreign number stays open.
    for (const other of [ask(reply(), number, 'RR000000019NO'), ask(reply({ senderReference: 'ORDER 1' })), ask(reply({ senderReference: undefined })),
      ask(reply({ numberOfConsignmentItems: 2 })), ask(reply({ domain: { isMultiParcel: true } })), ask(reply(), 'RR000000005DE')]) {
      await expect(other).rejects.toMatchObject({ kind: 'indeterminate' });
    }
  });

  it('validates inputs, response bytes, cancellation and malformed JSON', async () => {
    for (const number of ['123', 'RR000000006NO', 'RR000000004CN', `${NUMBER}&secret=value`]) expect(() => normalizeBringNumber(number)).toThrow(InvalidInputError);
    expect(normalizeBringNumber('rr 000000005 no')).toBe('RR000000005NO');
    const fetcher = vi.fn<typeof fetch>();
    await expect(new BringTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow(); expect(fetcher).not.toHaveBeenCalled();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new BringTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const invalid = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Unavailable</html>'));
    await expect(new BringTracker({ fetcher: invalid }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});
