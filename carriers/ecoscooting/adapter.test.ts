import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter, EcoscootingTracker } from './adapter.js';
import { normalizeEcoscootingNumber, parseEcoscooting } from './parser.js';
import { ecoscootingStatus } from './status.js';
import metadata from './carrier.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import { InvalidInputError } from '../../core/errors/index.js';

const NUMBER = '000000000000000001';
const OTHER = '000000000000000002';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const PORTUGAL_NUMBER = 'CNPRT00000000000000000001';
const SPAIN_NUMBER = 'CNESP00000000000000000001';
const portugalFixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered-portugal.json', import.meta.url), 'utf8'));
const referenceFixture = (number: string) => { const value = portugalFixture(); value.packageParam.trackingNumber = number; return value; };
const pickupFixture = () => JSON.parse(readFileSync(new URL('./fixtures/collected-pickup-point.json', import.meta.url), 'utf8'));
const returnedFixture = () => JSON.parse(readFileSync(new URL('./fixtures/returned-pickup-point.json', import.meta.url), 'utf8'));
const PICKUP_POINT = 'Example Parcel Shop\nCalle Ejemplo 1, 00000 Ejemplo';
/** A result without the recipient's postcode and the pickup PIN, which the fixtures hold as private markers. */
const shared = (result: object) => JSON.stringify({ ...result, receiver_address: undefined, pickup_code: undefined });

describe('Ecoscooting parcel history', () => {
  it.each([PORTUGAL_NUMBER, SPAIN_NUMBER])('binds %s history and its separate affirmative completion schema', number => {
    const result = normalizeCarrierResult(parseEcoscooting(referenceFixture(number), number));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Your shipment has been delivered successfully',
      last_update: '2026-01-10T12:00:00Z', delivered_at: '2026-01-10T12:00:00Z', weight_kg: 4.301 });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'registered']);
    // Sorting scans carry another local offset than last-mile scans; epochs keep them in order.
    expect(result.events?.slice(2, 4).map(event => event.time)).toEqual(['2026-01-08T12:00:00Z', '2026-01-07T12:00:00Z']);
    expect(result.receiver_address).toBe('PRIVATE_SYNTHETIC_POSTCODE');
    expect(shared(result)).not.toMatch(/PRIVATE|imgUrl|opCode|Latitude|Longitude|outOrder|toZip|feature|cainiaoId|solution/);
    for (const entry of statuses.entries) expect(ecoscootingStatus(entry.code, entry.wording)?.stage, entry.code).toBe(entry.stage);
    // The app's review reads the same records through the declared map.
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'ecoscooting', providerCode: entry.code, description: entry.wording }), entry.code).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    const wrong = referenceFixture(number.replace(/1$/, '2'));
    expect(() => parseEcoscooting(wrong, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const wrongScan = referenceFixture(number); wrongScan.statuses[1].mailNo = NUMBER;
    expect(() => parseEcoscooting(wrongScan, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('reads either code family as delivered with or without affirmative flags', () => {
    const value = referenceFixture(NUMBER);
    value.statuses.splice(1, 0, { ...value.statuses[1], actionCode: 'LM_DELIVERY_FAILURE', statusName: 'Delivery Attempt Failure',
      description: 'Your shipment delivery attempt failed [Recipient not at home]' });
    const result = normalizeCarrierResult(parseEcoscooting(value, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-10T12:00:00Z' });
    expect(result.events?.slice(0, 3).map(event => event.stage)).toEqual(['delivered', 'failed_attempt', 'out_for_delivery']);
    Object.assign(value.statuses[0], { status: 'finish', statusGroup: 'delivered' });
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'delivered' });
    const numeric = fixture(); delete numeric.statuses[0].status; delete numeric.statuses[0].statusGroup;
    expect(parseEcoscooting(numeric, NUMBER)).toMatchObject({ status: 'delivered', delivered_at: '2026-01-04T19:00:00Z' });
  });
  it('reads GTMS_SIGNED in the last-mile wording as delivered', () => {
    const numeric = fixture(); delete numeric.statuses[0].status; delete numeric.statuses[0].statusGroup;
    numeric.statuses[0].description = 'Your shipment has been delivered successfully';
    expect(parseEcoscooting(numeric, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-04T19:00:00Z' });
  });
  it('reads a delivery partner’s bare "delivered" as a delivery', () => {
    const numeric = fixture(); delete numeric.statuses[0].status; delete numeric.statuses[0].statusGroup;
    numeric.statuses[0].description = 'delivered';
    expect(parseEcoscooting(numeric, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-04T19:00:00Z' });
  });
  it.each([
    ['another description', { description: 'Your shipment has been collected by consignee at the parcelshop' }],
    ['another status name', { statusName: 'Different' }],
    ['one flag alone', { statusGroup: 'delivered' }],
    ['a failure flag', { status: 'error', statusGroup: 'delivered' }],
  ])('keeps GTMS_SIGNED without flags inconclusive with %s', (_label, change) => {
    const numeric = fixture(); delete numeric.statuses[0].status; delete numeric.statuses[0].statusGroup;
    Object.assign(numeric.statuses[0], change);
    expect(() => parseEcoscooting(numeric, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it.each(['status', 'statusGroup', 'description', 'statusName'])('rejects contradictory CN reference completion %s', field => {
    const value = portugalFixture(); value.statuses[0][field] = field === 'description' ? 'Not delivered' : 'Different';
    expect(() => parseEcoscooting(value, PORTUGAL_NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('reads a pickup-point collection as delivered, the shop’s check-in as waiting there and the courier’s hand-over as its round', () => {
    const result = normalizeCarrierResult(parseEcoscooting(pickupFixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Your shipment has been collected by consignee at the parcelshop',
      last_update: '2026-02-06T17:30:00Z', delivered_at: '2026-02-06T17:30:00Z', weight_kg: 1.25, pickup_point: PICKUP_POINT });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'failed_attempt', 'out_for_delivery', 'in_transit', 'registered', 'registered']);
    expect(result.pickup_code).toBe('PRIVATE_SYNTHETIC_PICKUP_PIN');
    expect(shared(result)).not.toMatch(/PRIVATE|imgUrl|opCode|opRemark|Latitude|Longitude|outOrder|toZip|feature|cainiaoId|popStation|pinCode/);
    // Checked in by the shop, the parcel waits there.
    const waiting = pickupFixture(); waiting.statuses.shift();
    expect(parseEcoscooting(waiting, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: PICKUP_POINT });
    expect(parseEcoscooting(waiting, NUMBER)).not.toHaveProperty('delivered_at');
    // "Delivered to PUDO" is the courier leaving it there, before the shop checks it in: it cannot be collected yet.
    waiting.statuses.shift();
    expect(parseEcoscooting(waiting, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', pickup_point: PICKUP_POINT });
    expect(parseEcoscooting(waiting, NUMBER)).not.toHaveProperty('delivered_at');
  });
  it('names the pickup point only once a scan places the parcel there', () => {
    const beforeArrival = pickupFixture(); beforeArrival.statuses = beforeArrival.statuses.slice(3);
    expect(parseEcoscooting(beforeArrival, NUMBER)).not.toHaveProperty('pickup_point');
    const nameOnly = pickupFixture(); nameOnly.popStationParam.detailAddress = ' ';
    expect(parseEcoscooting(nameOnly, NUMBER).pickup_point).toBe('Example Parcel Shop');
    const emptyPart = pickupFixture(); emptyPart.popStationParam.detailAddress = 'Calle Ejemplo 1, NaN, Ejemplo';
    expect(parseEcoscooting(emptyPart, NUMBER).pickup_point).toBe('Example Parcel Shop\nCalle Ejemplo 1, Ejemplo');
    const unnamed = pickupFixture(); unnamed.popStationParam = { pinCode: 'PRIVATE_SYNTHETIC_PICKUP_PIN' };
    expect(parseEcoscooting(unnamed, NUMBER)).not.toHaveProperty('pickup_point');
  });
  it('shows when the shop is open while a parcel waits there', () => {
    const waiting = (officeTime: unknown, toZipcode = '46015') => {
      const fixture = pickupFixture(); fixture.statuses.shift();
      Object.assign(fixture.popStationParam, { officeTime }); Object.assign(fixture.packageParam, { toZipcode });
      return fixture;
    };
    const day = 'Monday(09:15-14:00, 17:00-20:15)Tuesday(09:15-14:00, 17:00-20:15)Wednesday(10:30-15:00, 18:30-00:00)Thursday(09:15-14:00)Friday(20:00-09:00)Saturday(09:30-14:00)';
    const split = [['09:15', '14:00'], ['17:00', '20:15']];
    const week = [split, split, [['10:30', '15:00'], ['18:30', '24:00']], [['09:15', '14:00']], null, [['09:30', '14:00']], []];
    expect(parseEcoscooting(waiting(`${day}Sunday(Cerrado)`), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: PICKUP_POINT, pickup_hours: { time_zone: 'Europe/Madrid', week } });
    // A weekday the shop leaves out is not told.
    expect(parseEcoscooting(waiting(day), NUMBER).pickup_hours?.week).toEqual([...week.slice(0, 6), null]);
    for (const [postcode, zone] of [['35001', 'Atlantic/Canary'], ['2810-259', 'Europe/Lisbon'], ['9500-150', 'Atlantic/Azores']] as const) {
      expect(parseEcoscooting(waiting(day, postcode), NUMBER).pickup_hours?.time_zone).toBe(zone);
    }
    for (const [officeTime, postcode] of [['Lunes(09:00-14:00)', '46015'], ['L-V 9:00-14:00', '46015'], ['Monday(consultar)', '46015'], ['', '46015'], [null, '46015'], [day, 'EXAMPLE']] as const) {
      expect(parseEcoscooting(waiting(officeTime, postcode), NUMBER), String(officeTime)).not.toHaveProperty('pickup_hours');
    }
    // Neither the courier's hand-over at the shop nor a parcel already collected has a use for them.
    const underway = waiting(day); underway.statuses.shift();
    const collected = pickupFixture(); collected.popStationParam.officeTime = day; collected.packageParam.toZipcode = '46015';
    for (const reply of [underway, collected]) expect(parseEcoscooting(reply, NUMBER)).not.toHaveProperty('pickup_hours');
  });
  it('names no pickup point once the parcel goes back to the sender', () => {
    // From the deadline passing at the shop to the sender signing for it.
    for (const scans of [6, 0]) {
      const returned = returnedFixture(); returned.statuses = returned.statuses.slice(scans);
      returned.popStationParam = pickupFixture().popStationParam;
      expect(parseEcoscooting(returned, NUMBER)).toMatchObject({ current_stage: scans ? 'exception' : 'returned' });
      expect(parseEcoscooting(returned, NUMBER)).not.toHaveProperty('pickup_point');
      expect(parseEcoscooting(returned, NUMBER)).not.toHaveProperty('pickup_code');
    }
  });
  it('names no pickup point while a parcel nobody could collect there is on a new round', () => {
    const round = pickupFixture();
    round.statuses.splice(0, 1, { opTimestamp: '1770399000000', actionCode: 'GTMS_DO_DEPART', statusName: 'Out for Delivery', description: 'Your shipment is out for delivery' });
    const result = parseEcoscooting(round, NUMBER);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(result).not.toHaveProperty('pickup_point');
    expect(result).not.toHaveProperty('pickup_code');
  });
  it('names no pickup point once the courier delivers the parcel instead', () => {
    const atDoor = pickupFixture();
    atDoor.statuses.splice(0, 2,
      { opTimestamp: '1770399000000', actionCode: 'GTMS_SIGNED', statusName: 'Delivery Success', description: 'Parcel has been delivered successfully' },
      { opTimestamp: '1770372000000', actionCode: 'GTMS_DO_DEPART', statusName: 'Out for Delivery', description: 'Your shipment is out for delivery' });
    expect(parseEcoscooting(atDoor, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseEcoscooting(atDoor, NUMBER)).not.toHaveProperty('pickup_point');
    // The delivery code alone says so, with or without the round before it.
    atDoor.statuses.splice(1, 1);
    expect(parseEcoscooting(atDoor, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it.each([['statusName', 'Different'],['description', 'Not collected'], ['status', 'finish'], ['statusGroup', 'delivered']])('keeps a pickup-point collection inconclusive when %s changes or a flag appears', (field, value) => {
    const collected = pickupFixture(); collected.statuses[0][field] = value;
    expect(() => parseEcoscooting(collected, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('reads the last-mile family\'s pickup-point codes like the GTMS ones', () => {
    const value = pickupFixture();
    const codes: Record<string, string> = { GTMS_PUDO_SIGNED: 'PUDO_SIGN_SUCCESS', GTMS_STA_SIGNED: 'PUDO_DELIVERY', GTMS_PUDO_INBOUND: 'PUDO_INBOUND' };
    for (const row of value.statuses) row.actionCode = codes[row.actionCode] ?? row.actionCode;
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-02-06T17:30:00Z' });
    value.statuses.shift();
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: PICKUP_POINT });
    const flagged = pickupFixture(); flagged.statuses[0].actionCode = 'PUDO_SIGN_SUCCESS'; flagged.statuses[0].status = 'error';
    expect(() => parseEcoscooting(flagged, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it.each([['GTMS_STA_SIGNED', 'GTMS_PUDO_INBOUND'], ['PUDO_DELIVERY', 'PUDO_INBOUND']])('keeps a parcel the shop checked in ready for pickup when %s is filed after %s', (left, checkedIn) => {
    const value = pickupFixture();
    const inbound = value.statuses.findIndex((row: { actionCode: string }) => row.actionCode === 'GTMS_PUDO_INBOUND');
    const delivery = value.statuses.findIndex((row: { actionCode: string }) => row.actionCode === 'GTMS_STA_SIGNED');
    const [shop, courier, older] = [{ ...value.statuses[inbound], actionCode: checkedIn, opTimestamp: '1770372517000' },
      { ...value.statuses[delivery], actionCode: left, opTimestamp: '1770373081000' }, value.statuses.slice(Math.max(inbound, delivery) + 1)];
    value.statuses = [courier, shop, ...older];
    const result = parseEcoscooting(value, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: PICKUP_POINT });
    expect(result.events?.slice(0, 2).map(event => [event.stage, event.stage_source])).toEqual([['ready_for_pickup', 'none'], ['ready_for_pickup', undefined]]);
    // Left there first, as usual, it is a step of its own.
    value.statuses = [{ ...shop, opTimestamp: '1770373617000' }, courier, ...older];
    expect(parseEcoscooting(value, NUMBER).events?.slice(0, 2).map(event => event.stage)).toEqual(['ready_for_pickup', 'out_for_delivery']);
  });
  it('takes a Portuguese shop\'s scans on Spain\'s clock back an hour, and leaves a shop on the right clock alone', () => {
    const scan = (actionCode: string, at: string, timezone = '0') => {
      const [statusName, description] = ({ PUDO_SIGN_SUCCESS: ['PUDO Sign Success', 'Your shipment has been collected by consignee at the parcelshop'],
        PUDO_INBOUND: ['PUDO Inbound', 'Your shipment has arrived at parcelshop and you‘ll receive pickup instructions shortly'],
        PUDO_DELIVERY: ['PUDO Delivery', 'Delivered to PUDO'], LM_DELIVERY_DEPART: ['Out for Delivery', 'Your shipment is out for delivery'] } as const)[actionCode]!;
      return { actionCode, statusName, description, timezone, opTimestamp: String(Date.parse(at)) };
    };
    const read = (rows: ReturnType<typeof scan>[], number = PORTUGAL_NUMBER, toZipcode = '') => {
      const value = referenceFixture(number); value.statuses = rows; value.packageParam.toZipcode = toZipcode;
      const result = parseEcoscooting(value, number);
      return { ...result, times: result.events?.map(event => event.time) };
    };
    const courier = [scan('PUDO_DELIVERY', '2026-01-20T15:10:20Z'), scan('LM_DELIVERY_DEPART', '2026-01-20T09:30:40Z')];
    const shop = [scan('PUDO_SIGN_SUCCESS', '2026-01-21T18:25:35Z'), scan('PUDO_INBOUND', '2026-01-20T16:10:20Z')];
    const stated = [...shop, ...courier].map(row => new Date(Number(row.opTimestamp)).toISOString().replace('.000', ''));
    // Checked in to the second an hour after the courier left it: the same moment on two clocks.
    const mended = ['2026-01-21T17:25:35Z', '2026-01-20T15:10:20Z', ...stated.slice(2)];
    expect(read([...shop, ...courier])).toMatchObject({ times: mended, delivered_at: mended[0], last_update: mended[0] });
    expect(read(shop.slice(1).concat(courier))).toMatchObject({ times: mended.slice(1), last_update: mended[1], current_stage: 'ready_for_pickup' });
    // The seven-digit postcode names Portugal when the number does not.
    expect(read([...shop, ...courier], NUMBER, '0000-000').times).toEqual(mended);
    // Spain's scans stand, on the Canary Islands' clock too, and so does a clock other than winter's in Portugal.
    expect(read([...shop, ...courier], NUMBER, '00000').times).toEqual(stated);
    const summer = [...shop, ...courier].map(row => ({ ...row, timezone: '1' }));
    expect(read(summer).times).toEqual(stated);
    // A courier's scan within the hour before the check-in shows the shop's clock is right, for the collection as well.
    const right = [shop[0]!, scan('PUDO_DELIVERY', '2026-01-20T16:18:50Z'), shop[1]!, scan('LM_DELIVERY_DEPART', '2026-01-20T16:05:45Z')];
    expect(read(right).times).toEqual([stated[0], '2026-01-20T16:18:50Z', stated[1], '2026-01-20T16:05:45Z']);
  });
  it('reads an uncollected pickup-point parcel and its journey back as a return, over once the sender has it', () => {
    const result = normalizeCarrierResult(parseEcoscooting(returnedFixture(), NUMBER));
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Your shipment has been returned successfully to sender', weight_kg: 0.8 });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.map(event => event.stage)).toEqual(['returned', ...Array(6).fill('exception'), 'ready_for_pickup', 'out_for_delivery', 'out_for_delivery',
      'in_transit', 'in_transit', 'in_transit', 'registered']);
    expect(result.events?.map(event => event.provider_leg)).toEqual([...Array(7).fill('return'), ...Array(7).fill(undefined)]);
    expect(shared(result)).not.toMatch(/PRIVATE|imgUrl|opCode|opRemark|Latitude|Longitude|outOrder|toZip|feature|cainiaoId/);
    const expired = returnedFixture(); expired.statuses = expired.statuses.slice(6);
    expect(parseEcoscooting(expired, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception',
      last_status_text: 'Your shipment has expired at the parcelshop, and will be returned to sender' });
    const numeric = fixture(); numeric.statuses.unshift({ ...numeric.statuses[1], actionCode: 'RT_SIGNIN_SUCCESS', statusName: 'Return Success',
      description: 'Parcel has been returned back to the sender', opTimestamp: '1767900000000' });
    expect(parseEcoscooting(numeric, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });
  it('reads the exception wording under the GTMS failure code as a problem', () => {
    const value = fixture();
    value.statuses.unshift({ ...value.statuses[1], actionCode: 'GTMS_DEL_FAILURE', statusName: 'Delivery Failure',
      description: 'Your shipment has encountered an exception at last mile station [Parcel lost]', opTimestamp: '1767900000000' });
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // A lost parcel closed under a failed delivery's code, in either family, met no attempt.
    for (const actionCode of ['GTMS_DEL_FAILURE', 'LM_DELIVERY_FAILURE']) {
      const lost = 'Your shipment delivery attempt failed [Parcel lost]';
      expect(ecoscootingStatus(actionCode, lost)).toEqual({ status: 'exception', stage: 'exception' });
      Object.assign(value.statuses[0], { actionCode, statusName: lost, description: lost });
      expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: lost });
    }
    // The carrier labels a stolen parcel a failed attempt.
    value.statuses[0].actionCode = 'GTMS_DEL_FAILURE';
    value.statuses[0].description = 'Package stolen';
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    value.statuses[0].description = 'Delivery attempt failure, Not at home';
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(parseEcoscooting(value, NUMBER).events?.[0]?.stage).toBe('failed_attempt');
    // A pickup point closed when the courier came: the parcel is not there.
    value.statuses.unshift({ ...value.statuses[0], actionCode: 'GTMS_STA_SIGN_FAILURE', statusName: 'Delivery Failure',
      description: 'Service point closed', opTimestamp: '1767910000000' });
    const closed = parseEcoscooting(value, NUMBER);
    expect(closed).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Service point closed' });
    expect(closed).not.toHaveProperty('pickup_point');
  });
  it('puts the return ahead of the station exception listed first at the same second', () => {
    const value = fixture(); value.statuses.shift();
    const at = (opTimestamp: string, actionCode: string, statusName: string, description: string) =>
      ({ ...value.statuses[0], actionCode, statusName, description, opTimestamp });
    const exception = at('1768100000000', 'LM_PARCEL_EXCEPTION', 'Your shipment has encountered an exception at last mile station',
      'Your shipment has encountered an exception at last mile station');
    const back = at('1768100000000', 'LM_UNREACHABLE_RETURN', 'Return to Origin', 'Your shipment will be returned to its origin');
    value.statuses.unshift(exception, back);
    const result = parseEcoscooting(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Your shipment will be returned to its origin' });
    expect(result.events?.slice(0, 2).map(event => event.provider_code)).toEqual(['LM_UNREACHABLE_RETURN', 'LM_PARCEL_EXCEPTION']);
    // An exception after the return, a second later, stays the newest scan.
    value.statuses[0] = { ...exception, opTimestamp: '1768100001000' };
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: exception.description });
  });
  it('names the town of a scan, not the country alone', () => {
    const value = fixture();
    Object.assign(value.statuses[0], { location: 'Ejemplo' });
    Object.assign(value.statuses[1], { location: 'ES' });
    const events = parseEcoscooting(value, NUMBER).events!;
    expect(events[0]).toMatchObject({ location: 'Ejemplo' });
    expect(events[1]).not.toHaveProperty('location');
  });
  it('reads the first-mile order scans as registered rather than in transit', () => {
    const value = pickupFixture(); value.statuses = value.statuses.slice(-2);
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Shipment order created' });
  });
  it('keeps CN reference movement active and retains missing epochs without inferring display instants', () => {
    const value = portugalFixture(); delete value.statuses[0].opTimestamp;
    const result = parseEcoscooting(value, PORTUGAL_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null });
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '2026-01-10 12:00:00 UTC+0' });
    expect(result).not.toHaveProperty('delivered_at');
    value.statuses.shift();
    expect(parseEcoscooting(value, PORTUGAL_NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    value.statuses[0].actionCode = 'UNKNOWN';
    expect(parseEcoscooting(value, PORTUGAL_NUMBER)).toMatchObject({ status: 'unknown' });
  });
  it('binds the parcel and uses milliseconds while projecting only labelled grams and public scans', () => {
    const result = normalizeCarrierResult(parseEcoscooting(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-04T19:00:00Z', delivered_at: '2026-01-04T19:00:00Z', expected_delivery: null, weight_kg: 4.301 });
    expect(result.events).toHaveLength(4); expect(result.events?.[2]).toMatchObject({ stage: 'failed_attempt' });
    // The destination's postcode and town are the recipient's address; nothing else locates them.
    expect(result.receiver_address).toBe('PRIVATE_SYNTHETIC_POSTCODE Example City');
    expect(result.pickup_code).toBeUndefined();
    expect(shared(result)).not.toMatch(/PRIVATE|Latitude|Longitude|outOrder|toZip|feature/);
    // A postcode given as a number still reads; a town of another type is left out.
    const postcodeOnly = fixture(); postcodeOnly.packageParam.toZipcode = 1234; postcodeOnly.packageParam.toCity = { name: 'Example City' };
    expect(parseEcoscooting(postcodeOnly, NUMBER).receiver_address).toBe('1234');
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    const placed = fixture(); Object.assign(placed.statuses[0], { location: 'Ejemplo' });
    const waiting = pickupFixture(); waiting.statuses.shift(); waiting.packageParam.toZipcode = '46015'; waiting.popStationParam.officeTime = 'Monday(09:00-14:00)';
    const evidence: Record<string, boolean> = { opening_hours: !!parseEcoscooting(waiting, NUMBER).pickup_hours, history: !!result.events?.length, location: parseEcoscooting(placed, NUMBER).events?.[0]?.location === 'Ejemplo', weight: result.weight_kg === 4.301, delivered_at: !!result.delivered_at,
      pickup_point: parseEcoscooting(pickupFixture(), NUMBER).pickup_point === PICKUP_POINT,
      receiver_address: !!result.receiver_address, pickup_code: !!parseEcoscooting(pickupFixture(), NUMBER).pickup_code };
    for (const capability of metadata.capabilities) expect(evidence[capability], capability).toBe(true);
  });
  it('rejects wrong parcel and per-scan identities, malformed or excessive history', () => {
    const wrong = fixture(); wrong.packageParam.trackingNumber = OTHER;
    const scan = fixture(); scan.statuses[1].mailNo = OTHER;
    const excessive = fixture(); excessive.statuses = Array(501).fill(excessive.statuses[0]);
    const malformed = fixture(); malformed.statuses[1] = null;
    for (const value of [null, wrong, scan, excessive, malformed]) expect(() => parseEcoscooting(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('keeps query errors and failures inconclusive instead of claiming absence', () => {
    for (const value of [{ success: 'false', errorCode: 'P-011-0201-00-00-502', errorMsg: 'query logisticOrder by mailNo error' }, { success: true }, {}]) {
      expect(() => parseEcoscooting(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // Only the answers for a number without an order name the reason: a label not yet announced gets them too.
    expect(() => parseEcoscooting({ success: 'false', errorCode: 'P-011-0201-00-00-502', errorMsg: 'query logisticOrder by mailNo error' }, NUMBER))
      .toThrow(expect.objectContaining({ reason: 'portal_not_found' }));
    expect(() => parseEcoscooting({ success: 'false', errorCode: 'B00604', errorMsg: 'Logistics tracking number out of scope' }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    for (const value of [{ success: 'false', errorCode: 'S99', errorMsg: 'gateway error' }, { success: 'false', errorCode: 'B00502', errorMsg: 'System error' }]) {
      expect(() => parseEcoscooting(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
    }
  });
  it('recognizes a label it tracks and asks nothing for a number it does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(fixture())))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: 'false', errorCode: 'P-011-0201-00-00-502', errorMsg: 'query logisticOrder by mailNo error' })));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await expect(instance.recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    // The query error is Ecoscooting's answer that it shows no parcel, as for a label not yet announced.
    await expect(instance.recognize!(OTHER)).resolves.toEqual({ known: false });
    await expect(instance.recognize!('ZZ')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('reads a parcel listed without scans as having no history yet', async () => {
    const announced = fixture(); announced.statuses = []; announced.packageParam.dimWeight = {};
    expect(() => parseEcoscooting(announced, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const other = fixture(); other.statuses = []; other.packageParam.trackingNumber = OTHER;
    expect(() => parseEcoscooting(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // The listing names the parcel, so recognition knows it before its first scan.
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(announced)))
      .mockResolvedValueOnce(new Response(JSON.stringify(other)));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await expect(instance.recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: null });
    await expect(instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
  it.each(['1767553200', 1767553200000, '0', '-1767553200000', '1767553200000.5', 'not a clock'])('rejects wrong epoch units or shape %s', opTimestamp => {
    const value = fixture(); value.statuses[0].opTimestamp = opTimestamp;
    expect(() => parseEcoscooting(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('retains missing latest epoch as provider text without borrowing the display offset or older delivery', () => {
    const value = fixture(); delete value.statuses[0].opTimestamp;
    const result = parseEcoscooting(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null });
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '2026-01-04 20:00:00 UTC+1' });
    expect(result.events?.[0]).not.toHaveProperty('time'); expect(result).not.toHaveProperty('delivered_at');
    delete value.statuses[0].datetime; expect(parseEcoscooting(value, NUMBER).events?.[0]).not.toHaveProperty('time');
  });
  it('requires affirmative completion and takes status from the actual newest scan', () => {
    const incomplete = fixture(); incomplete.statuses[0].status = 'error';
    expect(() => parseEcoscooting(incomplete, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const contradiction = fixture(); contradiction.statuses[0].description = 'Not delivered';
    expect(() => parseEcoscooting(contradiction, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const value = fixture(); value.statuses.shift(); value.feature = 'Delivered';
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    value.statuses.shift(); expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(parseEcoscooting(value, NUMBER)).not.toHaveProperty('delivered_at');
  });
  it.each([{ weight: '4301', weightUnit: 'kg' }, { weight: '-1', weightUnit: 'g' }, { weight: 4301, weightUnit: 'g' }, { weight: '0', weightUnit: 'g' }, { weight: 'garbage', weightUnit: 'g' }])('omits ambiguous weight %s', dimWeight => {
    const value = fixture(); value.packageParam.dimWeight = dimWeight; expect(parseEcoscooting(value, NUMBER)).not.toHaveProperty('weight_kg');
  });
  it('preserves unknown/equal-time scans and provider order, deduplicating and bounding projection', () => {
    const value = fixture(); value.statuses.unshift({ ...value.statuses[0], actionCode: '__proto__', description: 'Awaiting review' });
    expect(parseEcoscooting(value, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Awaiting review' });
    expect(ecoscootingStatus('__proto__')).toBeUndefined();
    value.statuses.push(value.statuses[0]); expect(parseEcoscooting(value, NUMBER).events).toHaveLength(5);
    for (let i = 0; i < 110; i++) value.statuses.push({ ...value.statuses[0], description: `Public event ${i}` });
    expect(parseEcoscooting(value, NUMBER).events).toHaveLength(100);
  });
});

describe('Ecoscooting direct retrieval', () => {
  it('preserves full CN references in each fresh factory request and aligns detection boundaries', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
      new Response(JSON.stringify(referenceFixture(JSON.parse(new URLSearchParams(String(init?.body)).get('logistics_interface')!).mailNo))));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    for (const [input, number] of [[PORTUGAL_NUMBER, PORTUGAL_NUMBER], ['cnprt-00000000000000000001', PORTUGAL_NUMBER],
      [SPAIN_NUMBER, SPAIN_NUMBER], ['cnesp 00000000000000000001', SPAIN_NUMBER]] as const) {
      await expect(instance.track({ number: input })).resolves.toMatchObject({ status: 'delivered' });
      const form = new URLSearchParams(String(fetcher.mock.lastCall?.[1]?.body));
      expect(JSON.parse(form.get('logistics_interface')!).mailNo).toBe(number);
    }
    expect(fetcher).toHaveBeenCalledTimes(4);
    const patterns = metadata.detection.map(rule => new RegExp(rule.pattern));
    // Detection knows the label by its postcode and four zeros; the adapter takes any eighteen digits a reader files here.
    expect(patterns.some(pattern => pattern.test(NUMBER))).toBe(false);
    expect(normalizeEcoscootingNumber(NUMBER)).toBe(NUMBER);
    for (const number of ['280010000999999980', PORTUGAL_NUMBER, SPAIN_NUMBER]) {
      expect(patterns.some(pattern => pattern.test(number)), number).toBe(true);
      expect(normalizeEcoscootingNumber(number)).toBe(number);
    }
    // Cainiao issues other CN families elsewhere (CNUSUP in the US, CNFR…HD in
    // France); only the Spanish and Portuguese references belong to Ecoscooting.
    for (const number of ['CNPRT0000000000000000001', 'CNPRT000000000000000000001', 'CNESP0000000000000000001', 'CNFRA00000000000000000001',
      'CNUSUP00000000001', 'CNPRT00000000000000000001&x=1']) {
      expect(patterns.some(pattern => pattern.test(number)), number).toBe(false);
      await expect(instance.track({ number })).rejects.toThrow(InvalidInputError);
    }
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('puts back the CN of a reference typed without it, and names the full reference', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) =>
      new Response(JSON.stringify(referenceFixture(JSON.parse(new URLSearchParams(String(init?.body)).get('logistics_interface')!).mailNo))));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const patterns = metadata.detection.map(rule => new RegExp(rule.pattern));
    for (const [input, number] of [['PRT00000001234000000001', 'CNPRT00000001234000000001'], ['prt 0000000 1234 000000001', 'CNPRT00000001234000000001'],
      ['ESP00000123400000000001', 'CNESP00000123400000000001']] as const) {
      expect(normalizeEcoscootingNumber(input)).toBe(number);
      expect(patterns.some(pattern => pattern.test(input.replace(/[^A-Z0-9]/gi, '').toUpperCase())), input).toBe(true);
      await expect(instance.track({ number: input })).resolves.toMatchObject({ status: 'delivered', canonical_tracking_number: number });
      expect(JSON.parse(new URLSearchParams(String(fetcher.mock.lastCall?.[1]?.body)).get('logistics_interface')!).mailNo).toBe(number);
    }
    // The full reference needs no canonical number.
    await expect(instance.track({ number: 'CNPRT00000001234000000001' })).resolves.not.toHaveProperty('canonical_tracking_number');
    expect(fetcher).toHaveBeenCalledTimes(4);
    // Only the Spanish and Portuguese layouts, with the postcode's length and 1234, lose their CN.
    for (const number of ['PRT00000000000000000001', 'ESP00000000000000000001', 'FRA00000001234000000001', 'PRT0000000123400000001', 'ESP0000012340000000001']) {
      expect(patterns.some(pattern => pattern.test(number)), number).toBe(false);
      expect(() => normalizeEcoscootingNumber(number)).toThrow(InvalidInputError);
    }
  });
  it('tracks a SHEIN package number by the label Ecoscooting lists for it, without naming the label', async () => {
    const shein = 'C26010100000001';
    const listed = () => { const value = fixture(); value.packageParam.outOrderId = shein; return value; };
    expect(normalizeCarrierResult(parseEcoscooting(listed(), shein))).toMatchObject({ status: 'delivered', delivered_at: '2026-01-04T19:00:00Z' });
    const ownScan = listed(); ownScan.statuses[1].mailNo = NUMBER;
    expect(parseEcoscooting(ownScan, shein)).toMatchObject({ status: 'delivered' });
    // In Portugal the label is a CN reference, and an announced parcel is listed without scans.
    const portugal = () => { const value = portugalFixture(); value.packageParam.outOrderId = shein; return value; };
    const fromPortugal = parseEcoscooting(portugal(), shein);
    expect(fromPortugal).toMatchObject({ status: 'delivered' });
    expect(JSON.stringify(fromPortugal)).not.toContain(PORTUGAL_NUMBER);
    const announced = portugal(); announced.statuses = [];
    expect(() => parseEcoscooting(announced, shein)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    // The listing must name the SHEIN number beside one of Ecoscooting's labels, and scans that label.
    const otherOrder = listed(); otherOrder.packageParam.outOrderId = 'C26010100000002';
    const shortLabel = listed(); shortLabel.packageParam.trackingNumber = NUMBER.slice(1);
    const foreignLabel = portugal(); foreignLabel.packageParam.trackingNumber = 'CNFRA00000000000000000001';
    const otherScan = listed(); otherScan.statuses[1].mailNo = OTHER;
    for (const value of [otherOrder, shortLabel, foreignLabel, otherScan]) expect(() => parseEcoscooting(value, shein)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(listed())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const result = await instance.track({ number: shein });
    // The label starts with the delivery postcode, so the result never carries it.
    expect(result).toMatchObject({ status: 'delivered' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(JSON.stringify(result)).not.toContain(NUMBER);
    expect(JSON.parse(new URLSearchParams(String(fetcher.mock.lastCall?.[1]?.body)).get('logistics_interface')!).mailNo).toBe(shein);
    await expect(instance.recognize!(shein)).resolves.toMatchObject({ known: true });
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify(announced)));
    await expect(instance.recognize!(shein)).resolves.toEqual({ known: true, lastActivityAt: null });
    expect(fetcher).toHaveBeenCalledTimes(3);
    // A date SHEIN cannot have issued is refused before any request.
    for (const number of ['C26130100000001', 'D26010100000001']) await expect(instance.track({ number })).rejects.toThrow(InvalidInputError);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('sends one fresh anonymous form using exact public client configuration and identity', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await instance.track({ number: NUMBER }); await instance.track({ number: NUMBER }); expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe('https://de-link.cainiao.com/gateway/link.do'); expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
      const form = new URLSearchParams(String(init?.body));
      expect(JSON.parse(form.get('logistics_interface')!)).toEqual({ mailNo: NUMBER, locale: 'en_US', role: 'endUser' });
      expect(Object.fromEntries([...form].filter(([key]) => key !== 'logistics_interface'))).toEqual({ msg_type: 'CN_OVERSEA_LOGISTICS_INQUIRY_TRACKING', logistic_provider_id: 'DISTRIBUTOR_30250031', data_digest: 'suibianxie', to_code: 'CNL_EU' });
      const headers = new Headers(init?.headers); expect(headers.get('Content-Type')).toBe('application/x-www-form-urlencoded');
      expect(headers.has('Cookie') || headers.has('Authorization')).toBe(false); expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });
  it('sends a query that fails to reach the gateway once more, and one that hangs inside the budget', async () => {
    const dropped = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify(fixture())));
    await expect(new EcoscootingTracker({ fetcher: dropped }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(dropped).toHaveBeenCalledTimes(2);
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(new EcoscootingTracker({ fetcher }).fetch(NUMBER, { budgetMs: 15_000 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    await spent;
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([7_500, 15_000]);
  });
  it('gives the first query the time a parcel history takes, or the whole of a shorter budget', async () => {
    fakeBudgetClock();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(new EcoscootingTracker({ fetcher: hanging.fetcher }).fetch(NUMBER, { budgetMs: 4_000 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(4_000);
    await spent;
    expect(hanging.ended).toEqual([3_000, 4_000]);
    // Recognition's three seconds: a history sent after two arrives.
    const slow = delayedFetcher([{ afterMs: 2_000, reply: () => new Response(JSON.stringify(fixture())) }]);
    const read = new EcoscootingTracker({ fetcher: slow.fetcher }).fetch(NUMBER, { budgetMs: 3_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(read).resolves.toMatchObject({ status: 'delivered' });
    expect(slow.fetcher).toHaveBeenCalledOnce();
  });
  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s distinct from parcel absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new EcoscootingTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind }); expect(fetcher).toHaveBeenCalledOnce();
  });
  it('bounds invalid inputs, cancellation, fractional deadlines, body size and malformed JSON', async () => {
    const unused = vi.fn<typeof fetch>(); await expect(new EcoscootingTracker({ fetcher: unused }).fetch('ICP000000000000000001')).rejects.toThrow(InvalidInputError);
    await expect(new EcoscootingTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow(); expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => { await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true })); init?.signal?.throwIfAborted(); return new Response('{}'); });
    await expect(new EcoscootingTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001))); await expect(new EcoscootingTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Failure</html>')); await expect(new EcoscootingTracker({ fetcher: malformed }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});
