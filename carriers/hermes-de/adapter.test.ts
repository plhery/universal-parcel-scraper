import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HermesGermanyTracker, parseHermesGermanyResponse } from './adapter.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { viewerText } from '../../testing/viewerText.js';
import { STATUSES } from './status.js';

const NUMBER = 'H9999999999999999980';

const fixture = (name: string): Array<Record<string, unknown>> => JSON.parse(
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
) as Array<Record<string, unknown>>;
const delivered = () => fixture('delivered-neighbour');
const outForDelivery = () => fixture('out-for-delivery');
const atShop = (code: string): Array<Record<string, unknown>> => [{
  barcode: NUMBER,
  address: { addressType: 'PARCELSHOP', lastName: 'Example Kiosk', street: 'Beispielweg 1', zipCode: '10115', city: 'Beispielstadt', parcelShopId: '1' },
  parcelProgress: [
    { parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' },
    { parcelStatus: code, timestamp: '2026-09-03T09:00:00Z', historyText: 'Synthetic wording' },
  ],
}];
// A parcel handed to a partner abroad, with the link the page shows for that partner.
const abroad = (link: unknown, newest = 'INTERNATIONAL_ARRIVED_IN_COUNTRY'): Array<Record<string, unknown>> => [{
  barcode: NUMBER,
  parcelAttributes: { national: false },
  viewParameters: { internationalTrackingLink: link },
  parcelProgress: [
    { parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' },
    { parcelStatus: newest, timestamp: '2026-09-04T09:00:00Z' },
  ],
}];
const capabilities = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

afterEach(() => vi.restoreAllMocks());

describe('Hermes Germany', () => {
  it('orders and deduplicates real milestones, keeping display text and whom the address block names', () => {
    const result = parseHermesGermanyResponse(delivered(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'registered']);
    expect(result).toMatchObject({ receiver_name: 'Jane Example', receiver_address: 'Example Street 1' });
    expect(result.signed_by).toBeUndefined();
    expect(result.events?.[0]?.description).toContain('Nachbarn');
    expect(result.last_update).toBe('2026-09-03T09:00:00.000Z');
  });

  it('reads the neighbour who took the parcel, the recipient and a safe place from the address block', () => {
    const block = { lastName: 'Example', street: 'Example Street 3', zipCode: '12345', city: 'Example Town' };
    const named = (code: string, address: object) => parseHermesGermanyResponse([{ barcode: NUMBER, address,
      parcelProgress: [{ parcelStatus: 'DELIVERY_TOUR_STARTED', timestamp: '2026-09-03T07:00:00Z' }, { parcelStatus: code, timestamp: '2026-09-03T09:00:00Z' }] }], NUMBER);
    // The page heads the recipient's address with the neighbour, whom the block names in fields of their own.
    const recipient = { receiver_name: 'Example', receiver_address: 'Example Street 3\n12345 Example Town' };
    for (const addressType of ['NEIGHBOUR', 'EDL_NEIGHBOUR']) {
      const taken = { ...block, addressType, neighbourFirstName: 'Nora', neighbourLastName: 'Nextdoor' };
      expect(named('DELIVERED_NEIGHBOUR', taken)).toMatchObject({ status: 'delivered', signed_by: 'Nora Nextdoor', ...recipient });
      expect(viewerText(named('DELIVERED_NEIGHBOUR', taken))).not.toMatch(/Nora|Example Street/);
      expect(named('RETURN_TO_SENDER', taken).signed_by).toBeUndefined();
    }
    const unnamed = named('DELIVERED_NEIGHBOUR', { ...block, addressType: 'NEIGHBOUR' });
    expect(unnamed).toMatchObject(recipient);
    expect(unnamed.signed_by).toBeUndefined();
    expect(named('DELIVERED_HOMEDELIVERY', block)).toMatchObject({ receiver_name: 'Example', receiver_address: 'Example Street 3\n12345 Example Town' });
    const left = named('DELIVERED_DROPOFF', block);
    expect(left.receiver_address).toBe('Example Street 3\n12345 Example Town');
    expect(left.receiver_name).toBeUndefined();
    const shop = parseHermesGermanyResponse(atShop('PARCELSHOP_READY_FOR_COLLECTION'), NUMBER);
    const box = named('DELIVERED_PARCELBOX', { addressType: 'PARCELBOX', firstName: 'Hermes Box', lastName: '0001', street: 'Example Street', houseNumber: '7', zipCode: '12345', city: 'Example Town' });
    for (const point of [shop, box]) expect([point.receiver_name, point.receiver_address, point.signed_by]).toEqual([undefined, undefined, undefined]);
  });

  it('covers every capability declared in carrier.json', () => {
    expect(capabilities).toEqual(['history', 'location', 'eta', 'eta_window', 'sender_name', 'delivered_at', 'pickup_point',
      'provider_code', 'delivery_partner', 'delivery_tracking_number', 'opening_hours']);
    const result = parseHermesGermanyResponse(delivered(), NUMBER);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.provider_code)).toBe(true);
    expect(result.sender_name).toBe('Example Webshop GmbH');
    expect(result.delivered_at).toBe('2026-09-03T09:00:00.000Z');
    const active = parseHermesGermanyResponse(outForDelivery(), NUMBER);
    expect(active).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-09-03' });
    const slot = parseHermesGermanyResponse([{ ...outForDelivery()[0], forecast: {
      deliveryTimeFromUTC: '2026-09-03T08:00:00Z', deliveryTimeToUTC: '2026-09-03T11:59:59.999Z' } }], NUMBER);
    expect(slot).toMatchObject({ expected_delivery_from: '2026-09-03T10:00:00+02:00', expected_delivery: '2026-09-03T14:00:00+02:00' });
    expect(parseHermesGermanyResponse(atShop('PARCELSHOP_READY_FOR_COLLECTION'), NUMBER).pickup_point).toBeTruthy();
    expect(parseHermesGermanyResponse(abroad('https://tracking.postnord.com/en/?id=00370000000000000017'), NUMBER))
      .toMatchObject({ delivery_carrier: 'postnord', delivery_tracking_number: '00370000000000000017' });
    // `opening_hours` has its own test below.
  });

  it('tells when the point holding the parcel is open, from Monday on', () => {
    const open = (weekday: number, openFrom = '08:30', openTill = '18:00') => ({ openFrom, openTill, weekday });
    const waiting = (businessHours: unknown, code = 'PARCELSHOP_READY_FOR_COLLECTION', country = 'DEU') => {
      const [parcel] = atShop(code);
      return parseHermesGermanyResponse([{ ...parcel, address: { ...parcel!.address as object, country, businessHours } }], NUMBER);
    };
    const week = [open(1), open(2, '09:00', '12:30'), open(2, '14:00', '19:00'), open(3), open(4), open(5), open(6, '08:30', '12:00'), { closed: true, weekday: 7 }];
    const day = [['08:30', '18:00']];
    expect(waiting(week).pickup_hours).toMatchObject({ time_zone: 'Europe/Berlin',
      week: [day, [['09:00', '12:30'], ['14:00', '19:00']], day, day, day, [['08:30', '12:00']], []] });
    // A day left out, one closed and open at once and one that ends before it begins are not told.
    expect(waiting([open(1), { ...open(2), closed: true }, open(3, '18:00', '08:00'), open(8)]).pickup_hours?.week).toEqual([day, null, null, null, null, null, null]);
    for (const hours of [undefined, [], 'PRIVATE', [null], [{ closed: true, weekday: 7 }]]) expect(waiting(hours)).not.toHaveProperty('pickup_hours');
    for (const result of [waiting(week, 'PARCELSHOP_COLLECTED_BY_CUSTOMER'), waiting(week, 'REDIRECTED_TO_PARCELSHOP'), waiting(week, undefined, 'AUT')]) {
      expect(result).not.toHaveProperty('pickup_hours');
    }
  });

  it('places a row where its wording names the depot, the destination or the ParcelShop', () => {
    const at = (hour: number) => `2026-09-0${hour}T09:00:00Z`;
    const result = parseHermesGermanyResponse([{
      barcode: NUMBER,
      parcelProgress: [
        { parcelStatus: 'PARCELSHOP_DROP_OFF', timestamp: at(1),
          historyText: 'The Shipment was dropped off by the sender in the ParcelShop. Example Kiosk, Beispielweg 1, 12345 Musterhausen.' },
        { parcelStatus: 'TAKEN_OVER_BY_HERMES', timestamp: at(2),
          historyText: 'The shipment was taken over by Hermes in Beispieldorf (Musterstadt) and is prepared for further shipping.' },
        { parcelStatus: 'SORTED', timestamp: at(3), historyText: 'The shipment was prepared in Neu-Beispielburg for further shipping.' },
        { parcelStatus: 'ARRIVED_IN_DESTINATION_REGION', timestamp: at(4), historyText: 'The shipment has arrived in the destination region Musterstadt.' },
        { parcelStatus: 'INTERNATIONAL_ARRIVED_IN_COUNTRY', timestamp: at(5),
          historyText: 'The shipment has arrived in the destination country Spain and is prepared for the further shipping.' },
        { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: at(6), historyText: 'The shipment was prepared for further shipping (Spain).' },
        { parcelStatus: 'PARCELSHOP_READY_FOR_COLLECTION', timestamp: at(7),
          historyText: 'The shipment is ready for pick up in the Hermes parcel shop Example Kiosk, Beispielweg 2, 54321 Bad Beispiel-Ost max. 7 working days.' },
        { parcelStatus: 'DELIVERY_TOUR_STARTED', timestamp: at(8), historyText: 'The shipment was loaded into the delivery vehicle and is expected to be delivered today.' },
        // A partner's depot is in the country it names.
        { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: at(9), historyText: 'The shipment was prepared in EXEMPLEVILLE for further shipping (France).' },
      ],
    }], NUMBER);
    expect(result.events?.map((event) => event.location ?? null).reverse()).toEqual([
      'Musterhausen, Germany', 'Beispieldorf (Musterstadt), Germany', 'Neu-Beispielburg, Germany', 'Musterstadt, Germany',
      'Spain', 'Spain', 'Bad Beispiel-Ost, Germany', null, 'EXEMPLEVILLE, France',
    ]);
    const german = parseHermesGermanyResponse([{
      barcode: NUMBER,
      parcelProgress: [
        { parcelStatus: 'SORTED', timestamp: at(1), historyText: 'Die Sendung wurde in Beispielburg für den Weiterversand vorbereitet.' },
        { parcelStatus: 'PARCELSHOP_DROP_OFF', timestamp: at(2),
          historyText: 'Die Sendung wurde vom Absender im PaketShop Example Kiosk, Beispielweg 1, 12345 Musterhausen abgegeben.' },
        // Only a ParcelShop row's address is read.
        { parcelStatus: 'DELIVERED_NEIGHBOUR', timestamp: at(3), historyText: 'Zugestellt an Beispielweg 3, 12345 Musterhausen.' },
        { parcelStatus: 'TAKEN_OVER_BY_HERMES', timestamp: at(4),
          historyText: 'Die Sendung wurde von Hermes in Neu-Beispielburg übernommen und wird für den weiteren Versand vorbereitet.' },
        { parcelStatus: 'ARRIVED_IN_DESTINATION_REGION', timestamp: at(5), historyText: 'Die Sendung ist in der Zielregion Musterstadt angekommen.' },
        { parcelStatus: 'PARCELSHOP_COLLECTED_BY_CUSTOMER', timestamp: at(6),
          historyText: 'Die Sendung wurde im Hermes PaketShop Example Kiosk, Beispielweg 1, 12345 Bad Beispiel am See erfolgreich abgeholt.' },
        { parcelStatus: 'INTERNATIONAL_ARRIVED_IN_COUNTRY', timestamp: at(7),
          historyText: 'Die Sendung ist im Zielland Spanien angekommen und wird für den weiteren Versand vorbereitet.' },
        { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: at(8), historyText: 'Die Sendung wurde in EXEMPLEVILLE für den Weiterversand vorbereitet (Frankreich).' },
        // A return on its way back is placed like the parcel was.
        { parcelStatus: 'RETOURE_SORTED', timestamp: at(9), historyText: 'Die Retoure wurde in Beispielburg für den Weiterversand vorbereitet.' },
      ],
    }], NUMBER);
    expect(german.events?.map((event) => event.location ?? null).reverse()).toEqual([
      'Beispielburg, Germany', 'Musterhausen, Germany', null, 'Neu-Beispielburg, Germany', 'Musterstadt, Germany',
      'Bad Beispiel am See, Germany', 'Spanien', 'EXEMPLEVILLE, Frankreich', 'Beispielburg, Germany',
    ]);
  });

  it('ignores the pre-announcement preference booking', () => {
    const result = parseHermesGermanyResponse(outForDelivery(), NUMBER);
    expect(result.events?.map((event) => event.provider_code))
      .toEqual(['DELIVERY_TOUR_STARTED', 'HANDED_OVER', 'ANNOUNCED']);
  });

  it('reads Hermes taking over a parcel already on its way to it from abroad as the line\'s hand-over, in transit', () => {
    const payload = (codes: string[]) => [{ barcode: NUMBER,
      parcelProgress: codes.map((parcelStatus, day) => ({ parcelStatus, timestamp: `2026-09-0${day + 1}T09:00:00Z` })) }];
    const inbound = parseHermesGermanyResponse(payload(['ANNOUNCED', 'INTERNATIONAL_TRANSIT', 'TAKEN_OVER_BY_HERMES']), NUMBER);
    expect(inbound).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(inbound.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'registered']);
    expect(parseHermesGermanyResponse(payload(['INTERNATIONAL_TRANSIT', 'HANDED_OVER_TO_HERMES', 'SORTED']), NUMBER).events?.[1]?.stage).toBe('in_transit');
    // A parcel handed to Hermes in Germany is accepted, and so is a takeover before any transit from abroad.
    expect(parseHermesGermanyResponse(payload(['ANNOUNCED', 'TAKEN_OVER_BY_HERMES']), NUMBER)).toMatchObject({ current_stage: 'accepted' });
    expect(parseHermesGermanyResponse(payload(['TAKEN_OVER_BY_HERMES', 'INTERNATIONAL_TRANSIT']), NUMBER).events?.[1]?.stage).toBe('accepted');
  });

  it('gives no estimate from a delivery that happened or once the parcel goes back', () => {
    const payload = (code: string, extra: Record<string, unknown>) => [{ barcode: NUMBER, ...extra,
      parcelProgress: [{ parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' }, { parcelStatus: code, timestamp: '2026-09-03T09:00:00Z' }] }];
    const box = { parcelAttributes: { delivered: true, deliveredTimestamp: '2026-09-03T11:00:00+02:00' } };
    expect(parseHermesGermanyResponse(payload('DELIVERED_PARCELBOX', box), NUMBER))
      .toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: null });
    expect(parseHermesGermanyResponse(payload('RETURN_DELIVERED_TO_SENDER', { ...box, eta: '2026-09-04' }), NUMBER))
      .toMatchObject({ current_stage: 'returned', expected_delivery: null });
    expect(parseHermesGermanyResponse(payload('SORTED', { eta: '2026-09-04' }), NUMBER).expected_delivery).toBe('2026-09-04');
  });

  it('reads the forecast as a Berlin day, a slot on Berlin\'s clock or a span of days', () => {
    const forecast = (from: string, to: string, extra: Record<string, unknown> = {}) => parseHermesGermanyResponse([{
      barcode: NUMBER, forecast: { deliveryTimeFromUTC: from, deliveryTimeToUTC: to }, ...extra,
      parcelProgress: [{ parcelStatus: 'SORTED', timestamp: '2026-11-02T09:00:00Z' }] }], NUMBER);
    const point = forecast('2026-11-04T23:00:00Z', '2026-11-04T23:00:00Z');
    expect(point.expected_delivery).toBe('2026-11-05');
    expect(point).not.toHaveProperty('expected_delivery_from');
    const day = forecast('2026-11-04T23:00:00Z', '2026-11-05T22:59:59.999Z');
    expect(day.expected_delivery).toBe('2026-11-05');
    expect(day).not.toHaveProperty('expected_delivery_from');
    expect(forecast('2026-07-08T22:00:00Z', '2026-07-09T21:59:59.999Z').expected_delivery).toBe('2026-07-09');
    expect(forecast('2026-11-05T09:00:00Z', '2026-11-05T12:59:59.999Z')).toMatchObject({
      expected_delivery_from: '2026-11-05T10:00:00+01:00', expected_delivery: '2026-11-05T14:00:00+01:00' });
    expect(forecast('2026-11-04T23:00:00Z', '2026-11-06T22:59:59.999Z')).toMatchObject({
      expected_delivery_from: '2026-11-05', expected_delivery: '2026-11-06' });
    // The forecast comes before an older estimate field, and a reversed one gives none.
    expect(forecast('2026-11-04T23:00:00Z', '2026-11-05T22:59:59.999Z', { eta: '2026-11-09' }).expected_delivery).toBe('2026-11-05');
    expect(forecast('2026-11-05T12:00:00Z', '2026-11-05T09:00:00Z').expected_delivery).toBeNull();
  });

  it('expects the round Hermes repeats on the next working day, unless its forecast names a later one', () => {
    const missed = (parcelStatus: string, timestamp: string, extra: Record<string, unknown> = {}) => parseHermesGermanyResponse([{ barcode: NUMBER, ...extra,
      parcelProgress: [{ parcelStatus: 'DELIVERY_TOUR_STARTED', timestamp: '2026-10-29T07:00:00Z' }, { parcelStatus, timestamp }] }], NUMBER).expected_delivery;
    const forecast = (day: string) => ({ forecast: { deliveryTimeFromUTC: `${day}T09:00:00Z`, deliveryTimeToUTC: `${day}T12:59:59.999Z` } });
    expect(missed('DELIVERY_FAILED_NOT_MET_1X', '2026-10-30T14:00:00Z')).toBe('2026-10-31');
    // Saturday's round is repeated on Monday; midnight is Berlin's.
    expect(missed('DELIVERY_FAILED_NOT_MET_2X', '2026-10-31T14:00:00Z')).toBe('2026-11-02');
    expect(missed('DELIVERY_ABORTED_LACK_OF_TIME', '2026-11-02T23:30:00Z')).toBe('2026-11-04');
    // Over Christmas and the Sunday after it.
    expect(missed('DELIVERY_FAILED_NOT_MET_1X', '2026-12-24T14:00:00Z')).toBe('2026-12-28');
    expect(missed('DELIVERY_FAILED_NOT_MET_1X', '2026-10-30T14:00:00Z', forecast('2026-10-30'))).toBe('2026-10-31');
    expect(missed('DELIVERY_FAILED_NOT_MET_1X', '2026-10-30T14:00:00Z', forecast('2026-11-03'))).toBe('2026-11-03T14:00:00+01:00');
    expect(missed('DELIVERY_FAILED_NOT_MET_3X', '2026-10-30T14:00:00Z')).toBeNull();
  });

  it('keeps scans of one instant in the carrier\'s order', () => {
    const payload = [{ barcode: NUMBER, parcelProgress: [{ parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: 'HANDED_OVER', timestamp: '2026-09-03T07:00:00Z' }, { parcelStatus: 'DELIVERY_TOUR_STARTED', timestamp: '2026-09-03T07:00:00Z' }] }];
    expect(parseHermesGermanyResponse(payload, NUMBER).events?.map((event) => event.provider_code))
      .toEqual(['DELIVERY_TOUR_STARTED', 'HANDED_OVER', 'SORTED']);
  });

  it("reads a customer's own return on its way to the merchant, and a return after a failed delivery as an exception", () => {
    const progress = (...codes: string[]) => [{ barcode: NUMBER,
      parcelProgress: codes.map((parcelStatus, index) => ({ parcelStatus, timestamp: `2026-09-0${index + 1}T09:00:00Z` })) }];
    expect(parseHermesGermanyResponse(progress('PARCELSHOP_DROP_OFF', 'PARCELSHOP_COLLECTED_BY_DRIVER', 'RETOURE_SORTED'), NUMBER))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    const back = parseHermesGermanyResponse(progress('HANDED_OVER', 'DELIVERY_FAILED_NOT_MET_4X', 'RETOURE_SORTED'), NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events?.map((event) => event.stage)).toEqual(['exception', 'failed_attempt', 'accepted']);
    const own = parseHermesGermanyResponse(progress('RETOURE_ANNOUNCED', 'RETOURE_DROP_OFF', 'PARCELSHOP_COLLECTED_BY_DRIVER', 'RETOURE_IN_DELIVERY'), NUMBER);
    expect(own).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(own.events?.map((event) => event.stage)).toEqual(['out_for_delivery', 'accepted', 'accepted', 'registered']);
    expect(parseHermesGermanyResponse(progress('HANDED_OVER', 'DELIVERY_FAILED_NOT_MET_4X', 'RETOURE_IN_DELIVERY'), NUMBER).current_stage).toBe('exception');
    // The hubs that prepare it after the last round, or after the return's own scan, are on the way back too.
    for (const code of ['DELIVERY_FAILED_NOT_MET_4X', 'RETURN_TO_SENDER']) {
      expect(parseHermesGermanyResponse(progress('HANDED_OVER', 'SORTED', code, 'SORTED', 'SORTED'), NUMBER).events!.map((event) => event.stage))
        .toEqual(['exception', 'exception', code === 'RETURN_TO_SENDER' ? 'exception' : 'failed_attempt', 'in_transit', 'accepted']);
      expect(parseHermesGermanyResponse(progress('HANDED_OVER', 'SORTED', code, 'SORTED'), NUMBER).events!.map((event) => event.return_state))
        .toEqual(['under_way', code === 'RETURN_TO_SENDER' ? 'under_way' : undefined, undefined, undefined]);
    }
    // Hermes takes the parcel out again after the fourth round: what follows is no return.
    expect(parseHermesGermanyResponse(progress('HANDED_OVER', 'DELIVERY_FAILED_NOT_MET_4X', 'DELIVERY_TOUR_STARTED', 'DELIVERY_FAILED_MISROUTED'), NUMBER))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // After a third round the recipient can still book a delivery.
    expect(parseHermesGermanyResponse(progress('HANDED_OVER', 'DELIVERY_FAILED_NOT_MET_3X', 'SORTED'), NUMBER).current_stage).toBe('in_transit');
  });

  it("reads a Vinted sale's hand-over to Vinted's hub abroad as in transit, and a return handed to a merchant as returned", () => {
    const handedTo = (historyText: string) => [{ barcode: NUMBER, parcelProgress: [
      { parcelStatus: 'RETOURE_ANNOUNCED', timestamp: '2026-09-01T09:00:00Z' },
      { parcelStatus: 'RETOURE_DROP_OFF', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: 'RETOURE_SORTED', timestamp: '2026-09-03T09:00:00Z' },
      { parcelStatus: 'RETOURE_DELIVERED', timestamp: '2026-09-05T09:00:00Z', historyText },
    ] }];
    for (const text of ['Die Retoure wurde dem Absender Vinted - FR erfolgreich übergeben.',
      'The retoure was successfully handed over to the sender Vinted - FR.']) {
      const vinted = parseHermesGermanyResponse(handedTo(text), NUMBER);
      expect(vinted).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: text });
      expect(vinted.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted', 'registered']);
      expect(statusMapAnswer({ carrier: 'hermes-de', providerCode: 'RETOURE_DELIVERED', description: text })).toMatchObject({ stage: 'in_transit' });
    }
    const merchant = 'Die Retoure wurde dem Absender Beispiel Shop erfolgreich übergeben.';
    expect(parseHermesGermanyResponse(handedTo(merchant), NUMBER)).toMatchObject({ current_stage: 'returned' });
    expect(statusMapAnswer({ carrier: 'hermes-de', providerCode: 'RETOURE_DELIVERED', description: merchant })).toMatchObject({ stage: 'returned' });
  });

  it.each([
    ['ATG_OUT_OF_WAREHOUSE', 'registered'],
    ['PARCELSHOP_DROP_OFF', 'accepted'],
    ['RETURN_TO_SENDER', 'exception'],
    ['RETURN_DELIVERED_TO_SENDER', 'returned'],
    ['RETOURE_DELIVERED', 'returned'],
    ['RETOURE_SORTED', 'in_transit'],
    ['RETOURE_DROP_OFF', 'accepted'],
    ['DELIVERY_FAILED', 'failed_attempt'],
    ['REDIRECTED_TO_PARCELSHOP', 'in_transit'],
    ['READY_FOR_PICKUP', 'ready_for_pickup'],
  ])('does not confuse %s with delivery', (code, stage) => {
    expect(STATUSES[code]?.stage).toBe(stage);
    const payload = [{ barcode: NUMBER, parcelProgress: [{ parcelStatus: code, timestamp: '2026-09-03T09:00:00Z' }] }];
    expect(parseHermesGermanyResponse(payload, NUMBER).current_stage).toBe(stage);
  });

  it('rejects missing, ambiguous, mismatched and malformed histories', () => {
    expect(() => parseHermesGermanyResponse({}, NUMBER)).toThrow('invalid tracking response');
    expect(() => parseHermesGermanyResponse([], NUMBER)).toThrow('could not locate');
    expect(() => parseHermesGermanyResponse(delivered(), 'H9999999999999999999')).toThrow('different');
    expect(() => parseHermesGermanyResponse([...delivered(), ...delivered()], NUMBER)).toThrow('ambiguous');
    for (const parcelProgress of [[], [null], [{ parcelStatus: 'ANNOUNCED', timestamp: 'nonsense' }]]) {
      expect(() => parseHermesGermanyResponse([{ barcode: NUMBER, parcelProgress }], NUMBER)).toThrow();
    }
    expect(parseHermesGermanyResponse([{ barcode: NUMBER, parcelProgress: [
      { parcelStatus: 'FUTURE_STATUS', timestamp: '2026-09-03T09:00:00Z' },
    ] }], NUMBER)).toMatchObject({ status: 'unknown' });
  });

  it('answers a reference with the one parcel the search resolves it to, under that parcel\'s barcode', () => {
    // A synthetic reference failing the barcode check digit, and a synthetic barcode passing it.
    const reference = '60000000000001';
    const barcode = '01234567890128';
    const payload = () => [{ barcode, parcelProgress: [
      { parcelStatus: 'PARCELSHOP_DROP_OFF', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: 'PARCELSHOP_COLLECTED_BY_DRIVER', timestamp: '2026-09-02T15:00:00Z' },
    ] }];
    expect(parseHermesGermanyResponse(payload(), reference, { references: true })).toMatchObject({
      current_stage: 'accepted', canonical_tracking_number: barcode,
    });
    // Recognition asks for the barcode itself, and two parcels are ambiguous.
    expect(() => parseHermesGermanyResponse(payload(), reference)).toThrow('different');
    expect(() => parseHermesGermanyResponse([...payload(), ...payload()], reference, { references: true })).toThrow('ambiguous');
    expect(parseHermesGermanyResponse(payload(), barcode).canonical_tracking_number).toBeUndefined();
    // A number of another shape must be the barcode answering.
    expect(() => parseHermesGermanyResponse(payload(), 'H1234567890123456', { references: true })).toThrow('different');
  });

  it('answers a reference that passes the barcode check digit, as a luggage order can', () => {
    // A synthetic Deutsche Bahn luggage order number passing the check digit, resolved to its piece's barcode.
    const order = '60000000000002';
    const barcode = '01234567890128';
    const payload = [{ barcode, parcelAttributes: { parcelCategory: 'LUGGAGE' }, parcelProgress: [
      { parcelStatus: 'PARCELSHOP_DROP_OFF', timestamp: '2026-11-23T14:59:06.000Z',
        historyText: 'The luggage was dropped off by the sender at the parcel shop Example Shop, Example Street 1, 12345 Example Town.' },
      { parcelStatus: 'PARCELSHOP_COLLECTED_BY_DRIVER', timestamp: '2026-11-23T17:25:53.095Z',
        historyText: 'The luggage was picked up by Hermes in the parcel shop.' },
      { parcelStatus: 'SORTED', timestamp: '2026-11-23T18:06:39.000Z',
        historyText: 'The luggage was prepared in Example Depot for further shipping.' },
    ] }];
    expect(parseHermesGermanyResponse(payload, order, { references: true })).toMatchObject({
      current_stage: 'in_transit', canonical_tracking_number: barcode, events: { length: 3 },
    });
    expect(() => parseHermesGermanyResponse(payload, order)).toThrow('different');
  });

  it('answers a barcode asked with a leading zero too many under the barcode itself', () => {
    const barcode = '01234567890128';
    const payload = () => [{ barcode, parcelProgress: [{ parcelStatus: 'PARCELSHOP_DROP_OFF', timestamp: '2026-09-02T09:00:00Z' }] }];
    expect(parseHermesGermanyResponse(payload(), `0${barcode}`, { references: true })).toMatchObject({
      current_stage: 'accepted', canonical_tracking_number: barcode,
    });
    // Recognition takes it too, as the parcel's own number; another first digit, or a barcode failing its check, is another number.
    expect(parseHermesGermanyResponse(payload(), `0${barcode}`)).toMatchObject({ canonical_tracking_number: barcode });
    expect(() => parseHermesGermanyResponse(payload(), `1${barcode}`, { references: true })).toThrow('different');
    const unchecked = '01234567890129';
    expect(() => parseHermesGermanyResponse([{ ...payload()[0]!, barcode: unchecked }], `0${unchecked}`, { references: true }))
      .toThrow('different');
  });

  it('exposes sender and keeps unknown latest as unknown, not an error', () => {
    const result = parseHermesGermanyResponse(delivered(), NUMBER);
    expect(result).toMatchObject({ sender_name: 'Example Webshop GmbH', delivered_at: '2026-09-03T09:00:00.000Z' });
    // The page heads a return's destination with the company, which is not its sender.
    const direction = (directionEnum: string) => parseHermesGermanyResponse([{ ...delivered()[0]!, parcelAttributes: { directionEnum } }], NUMBER);
    expect(direction('RETURN')).toHaveProperty('sender_name', null);
    for (const own of ['DELIVERY', 'RETURN_TO_SENDER']) expect(direction(own).sender_name).toBe('Example Webshop GmbH');
    const unknown = parseHermesGermanyResponse([{ barcode: NUMBER, parcelProgress: [
      { parcelStatus: 'FUTURE_STATUS', timestamp: '2026-09-03T09:00:00Z' },
    ] }], NUMBER);
    expect(unknown).toMatchObject({ status: 'unknown' });
  });

  it('only requests the public history and never the address endpoint', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(delivered())));
    await expect(new HermesGermanyTracker().fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(`https://api.my-deliveries.de/tnt/v2/shipments/search/${NUMBER}`,
      expect.objectContaining({ cache: 'no-store', redirect: 'error', headers: expect.objectContaining({ 'X-Language': 'en' }) }));
  });

  it('asks for German for a German reader and English for anyone else', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(delivered())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    for (const [language, asked] of [['de', 'de'], ['de-AT', 'de'], ['fr', 'en'], [null, 'en']] as const) {
      await instance.track({ number: NUMBER, language });
      const headers = fetcher.mock.calls.at(-1)?.[1]?.headers as Record<string, string>;
      expect(headers['X-Language']).toBe(asked);
    }
  });

  it('reads a delivery at the address as a delivery', () => {
    const payload = delivered();
    payload[0]!.parcelProgress = (payload[0]!.parcelProgress as Array<Record<string, unknown>>).map((entry) => entry.parcelStatus === 'DELIVERED_NEIGHBOUR'
      ? { ...entry, parcelStatus: 'DELIVERED_INHOUSE', historyText: 'Die Sendung wurde an der Empfangsadresse zugestellt.' } : entry);
    payload[0]!.parcelAttributes = { ...(payload[0]!.parcelAttributes as object), delivered: false };
    const result = parseHermesGermanyResponse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', provider_code: 'DELIVERED_INHOUSE' });
    // Handed to an employee, as at a business.
    payload[0]!.parcelProgress = (payload[0]!.parcelProgress as Array<Record<string, unknown>>).map((entry) => entry.parcelStatus === 'DELIVERED_INHOUSE'
      ? { ...entry, parcelStatus: 'DELIVERED_AT_EMPLOYEE', historyText: 'Die Sendung wurde zugestellt (an einen Mitarbeiter übergeben).' } : entry);
    expect(parseHermesGermanyResponse(payload, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it("reads the partner's sort minutes after the shop abroad reported the parcel ready as a notice of that receipt", () => {
    const rows = [
      { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: 'INTERNATIONAL_PUDO_READY_FOR_COLLECTION', timestamp: '2026-09-02T10:55:00Z' },
      { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: '2026-09-02T11:00:00Z', historyText: 'The shipment was prepared in EXEMPLEVILLE for further shipping (France).' },
    ];
    const result = parseHermesGermanyResponse([{ barcode: NUMBER, parcelProgress: rows }], NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(result.events?.[0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'none', provider_code: 'INTERNATIONAL_SORTED' });
    // Hours later, the sort moves the parcel on.
    const later = parseHermesGermanyResponse([{ barcode: NUMBER, parcelProgress: [...rows.slice(0, 2),
      { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: '2026-09-02T15:00:00Z' }] }], NUMBER);
    expect(later).toMatchObject({ current_stage: 'in_transit' });
  });

  it('reads a parcel abroad its recipient did not collect as going back, whatever the delivered flag says', () => {
    const rows = [
      { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: 'INTERNATIONAL_PUDO_READY_FOR_COLLECTION', timestamp: '2026-09-02T13:00:00Z' },
      { parcelStatus: 'INTERNATIONAL_PUDO_NOT_COLLECTED', timestamp: '2026-09-10T15:00:00Z' },
      { parcelStatus: 'INTERNATIONAL_UNDELIVERABLE', timestamp: '2026-09-10T15:00:01Z' },
      { parcelStatus: 'INTERNATIONAL_SORTED', timestamp: '2026-09-12T21:00:00Z' },
      { parcelStatus: 'INTERNATIONAL_DELIVERED', timestamp: '2026-09-13T22:00:00Z', historyText: 'The shipment was successfully delivered.' },
    ];
    const reply = (progress: Array<Record<string, unknown>>) =>
      [{ barcode: NUMBER, parcelAttributes: { delivered: true }, parcelProgress: progress }];
    const handedBack = parseHermesGermanyResponse(reply(rows), NUMBER);
    expect(handedBack).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(handedBack).not.toHaveProperty('delivered_at');
    expect(handedBack.events?.[0]).toMatchObject({ stage: 'exception', provider_code: 'INTERNATIONAL_DELIVERED' });
    const home = parseHermesGermanyResponse(reply([
      ...rows,
      { parcelStatus: 'SORTED', timestamp: '2026-09-15T08:00:00Z' },
      { parcelStatus: 'RETURN_DELIVERED_TO_SENDER', timestamp: '2026-09-18T09:00:00Z' },
    ]), NUMBER);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(home).not.toHaveProperty('delivered_at');
    // A delivery abroad before any parcel-shop miss stays a delivery.
    const delivered = parseHermesGermanyResponse(reply([rows[0]!, rows[1]!, rows[5]!]), NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('names the partner abroad and its number from the link the page gives for that partner', () => {
    for (const [link, carrier, number] of [
      ['https://www.postnord.dk/en/track-and-trace?shipmentId=00370000000000000017', 'postnord', '00370000000000000017'],
      ['https://www.correos.es/es/es/herramientas/localizador/envios/detalle?tracking-number=PQ0ZZZ0000000000000000X', 'correos-spain', 'PQ0ZZZ0000000000000000X'],
      ['https://inpost.pl/sledzenie-przesylek?number=600000000000000000000000', 'inpost', '600000000000000000000000'],
      ['https://www.hrparcel.com/traccia-spedizioni/?barcode=' + NUMBER, 'hr-parcel', NUMBER],
      ['https://www.postaonline.cz/trackandtrace/-/zasilka/DR0000000000CZ', 'ceska-posta', 'DR0000000000CZ'],
      ['https://tracking.dpd.de/status/en_US/parcel/01234567890123', 'dpd-de', '01234567890123'],
    ]) {
      expect(parseHermesGermanyResponse(abroad(link), NUMBER), link)
        .toMatchObject({ status: 'in_transit', delivery_carrier: carrier, delivery_tracking_number: number });
    }
    // An unmapped newest row keeps the partner too.
    expect(parseHermesGermanyResponse(abroad('https://inpost.pl/sledzenie-przesylek?number=600000000000000000000000', 'NEW_CODE'), NUMBER))
      .toMatchObject({ status: 'unknown', delivery_carrier: 'inpost' });
    // A home page, a host no catalog link belongs to (whatever shape its number has), Hermes's own
    // page and a link that is no URL name no partner.
    for (const link of ['https://www.post.at/', 'https://partner.example/track?id=EE123456785CN',
      `https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#${NUMBER}`, 'Sendungsdetails', 42, null]) {
      const result = parseHermesGermanyResponse(abroad(link), NUMBER);
      expect(result, String(link)).not.toHaveProperty('delivery_carrier');
      expect(result, String(link)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('does not give an unknown historical update the delivered shipment stage', () => {
    const payload = delivered();
    (payload[0]!.parcelProgress as unknown[]).push({ parcelStatus: 'FUTURE_STATUS', timestamp: '2026-09-02T09:00:00Z' });
    const result = parseHermesGermanyResponse(payload, NUMBER);
    expect(result.current_stage).toBe('delivered');
    expect(result.events?.find((event) => event.provider_code === 'FUTURE_STATUS')).not.toHaveProperty('stage');
  });

  it.each([
    ['PARCELSHOP_READY_FOR_COLLECTION', 'ready_for_pickup', 'out_for_delivery'],
    ['PARCELSHOP_COLLECTED_BY_CUSTOMER', 'delivered', 'delivered'],
    ['INTERNATIONAL_DELIVERED', 'delivered', 'delivered'],
    ['INTERNATIONAL_ARRIVED_IN_COUNTRY', 'in_transit', 'in_transit'],
    ['INTERNATIONAL_SORTED', 'in_transit', 'in_transit'],
    ['INTERNATIONAL_DELIVERY_TOUR_STARTED', 'out_for_delivery', 'out_for_delivery'],
    ['INTERNATIONAL_DELIVERY_FAILED', 'failed_attempt', 'exception'],
    ['INTERNATIONAL_DELIVERY_FAILED_ADDRESS', 'failed_attempt', 'exception'],
    ['INTERNATIONAL_DELIVERY_FAILED_NOT_MET', 'failed_attempt', 'exception'],
    ['INTERNATIONAL_PUDO_READY_FOR_COLLECTION', 'ready_for_pickup', 'out_for_delivery'],
    ['INTERNATIONAL_PUDO_NOT_COLLECTED', 'exception', 'exception'],
    ['INTERNATIONAL_UNDELIVERABLE', 'exception', 'exception'],
    ['DELIVERY_ABORTED_LACK_OF_TIME', 'in_transit', 'in_transit'],
    ['DELIVERY_FAILED_MISROUTED', 'in_transit', 'in_transit'],
    ['INTERNATIONAL_DELIVERED_SAFEPLACE', 'delivered', 'delivered'],
    ['DELIVERY_FAILED_ADDRESS_PROBLEM', 'failed_attempt', 'exception'],
    ['DELIVERY_FAILED_NOT_MET_1X', 'failed_attempt', 'exception'],
    ['DELIVERY_FAILED_NOT_MET_2X', 'failed_attempt', 'exception'],
    ['DELIVERY_FAILED_NOT_MET_3X', 'failed_attempt', 'exception'],
    ['DELIVERY_FAILED_NOT_MET_4X', 'failed_attempt', 'exception'],
  ])('reads %s as %s', (code, stage, status) => {
    const payload = [{ barcode: NUMBER, parcelProgress: [
      { parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: code, timestamp: '2026-09-03T09:00:00Z', historyText: 'Synthetic wording' },
    ] }];
    const result = parseHermesGermanyResponse(payload, NUMBER);
    expect(result).toMatchObject({ status, current_stage: stage });
    expect(result.events?.[0]).toMatchObject({ stage, provider_code: code });
  });

  it('takes a code with digits, and leaves an unknown one to the wording rules', () => {
    const payload = [{ barcode: NUMBER, parcelProgress: [
      { parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' },
      { parcelStatus: 'FUTURE_STATUS_2X', timestamp: '2026-09-03T09:00:00Z', historyText: 'Synthetic wording' },
    ] }];
    const result = parseHermesGermanyResponse(payload, NUMBER);
    expect(result.events?.[0]).toMatchObject({ provider_code: 'FUTURE_STATUS_2X' });
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('drops a booked ParcelShop, delivery day or address like a booked safe place', () => {
    for (const [parcelStatus, historyText] of [
      ['EDL_BOOKED_PARCELSHOP', 'Für die Sendung wurde ein WunschPaketShop gebucht.'],
      ['EDL_BOOKED_NEIGHBOUR', 'Für die Sendung wurde ein WunschNachbar gebucht.'],
      ['EDL_BOOKED_NEW_ADDRESS', 'For this delivery a desired address was booked. The shipment will be redirected there.'],
      // Its wording names the delivery, which the wording fallback would read as out for delivery.
      ['EDL_BOOKED_DAY', 'Ein WunschTag für die Zustellung wurde gebucht.'],
      ['EDL_BOOKED_NEW_ADDRESS', 'Für die Lieferung wurde die Zustellung an eine Wunschadresse gebucht. Das Gepäck wird dorthin umgeleitet.'],
    ]) {
      const payload = [{ barcode: NUMBER, parcelProgress: [
        { parcelStatus: 'SORTED', timestamp: '2026-09-02T09:00:00Z' },
        { parcelStatus, timestamp: '2026-09-03T09:00:00Z', historyText },
      ] }];
      const result = parseHermesGermanyResponse(payload, NUMBER);
      expect(result.events?.map((event) => event.provider_code)).toEqual(['SORTED']);
      expect(result.current_stage).toBe('in_transit');
    }
  });

  it('keeps a parcel in a Hermes Box ready for pickup until the recipient takes it out', () => {
    const inBox = (code: string, view?: Record<string, unknown>, extra: Array<Record<string, unknown>> = []) => [{
      barcode: NUMBER,
      parcelAttributes: { delivered: true },
      ...(view ? { viewParameters: view } : {}),
      parcelProgress: [
        { parcelStatus: 'DELIVERY_TOUR_STARTED', timestamp: '2026-09-03T07:00:00Z' },
        { parcelStatus: code, timestamp: '2026-09-03T09:00:00Z' },
        ...extra,
      ],
    }];
    const waiting = { status: 'out_for_delivery', current_stage: 'ready_for_pickup' };
    expect(parseHermesGermanyResponse(inBox('DELIVERED_PARCELBOX'), NUMBER)).toMatchObject(waiting);
    expect(parseHermesGermanyResponse(inBox('DELIVERED_PARCELBOX', { readyForParcelBoxCollection: true }), NUMBER)).toMatchObject(waiting);
    const unflagged = parseHermesGermanyResponse(inBox('DELIVERED', { readyForParcelBoxCollection: true }), NUMBER);
    expect(unflagged).toMatchObject(waiting);
    expect(unflagged.events?.[0]?.stage).toBe('ready_for_pickup');
    expect(unflagged).not.toHaveProperty('delivered_at');
    // Taken out: the page no longer offers the pickup code, or a collection row follows.
    expect(parseHermesGermanyResponse(inBox('DELIVERED_PARCELBOX', { readyForParcelBoxCollection: false }), NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-09-03T09:00:00.000Z' });
    expect(parseHermesGermanyResponse(inBox('DELIVERED_PARCELBOX', undefined,
      [{ parcelStatus: 'PICKED_UP_BY_RECIPIENT', timestamp: '2026-09-04T09:00:00Z' }]), NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // Hermes's own codes for the box: put in by the driver, then taken out, which the flag does not undo.
    expect(parseHermesGermanyResponse(inBox('HBX_DEPOSITED_BY_DRIVER'), NUMBER)).toMatchObject(waiting);
    const taken = [{ parcelStatus: 'HBX_COLLECTED_BY_CUSTOMER', timestamp: '2026-09-03T18:00:00Z' }];
    for (const view of [undefined, { readyForParcelBoxCollection: true }]) {
      expect(parseHermesGermanyResponse(inBox('HBX_DEPOSITED_BY_DRIVER', view, taken), NUMBER))
        .toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-09-03T18:00:00.000Z' });
    }
    // A doorstep or neighbour delivery stays delivered, and the flag never hides a return.
    expect(parseHermesGermanyResponse(inBox('DELIVERED_NEIGHBOUR'), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseHermesGermanyResponse(inBox('RETURN_TO_SENDER', { readyForParcelBoxCollection: true }), NUMBER).current_stage).toBe('exception');
  });

  it('names the ParcelShop or Hermes Box that holds the parcel or handed it over, and no other address as the point', () => {
    expect(parseHermesGermanyResponse(atShop('PARCELSHOP_READY_FOR_COLLECTION'), NUMBER).pickup_point)
      .toBe('Example Kiosk\nBeispielweg 1\n10115 Beispielstadt');
    expect(parseHermesGermanyResponse(atShop('PARCELSHOP_COLLECTED_BY_CUSTOMER'), NUMBER))
      .toMatchObject({ current_stage: 'delivered', pickup_point: 'Example Kiosk\nBeispielweg 1\n10115 Beispielstadt' });
    // A first name on a shop's address is a person's, not the shop's.
    const owned = atShop('PARCELSHOP_READY_FOR_COLLECTION');
    owned[0]!.address = { ...(owned[0]!.address as object), firstName: 'Alex' };
    expect(parseHermesGermanyResponse(owned, NUMBER).pickup_point).toBe('Example Kiosk\nBeispielweg 1\n10115 Beispielstadt');
    // A Hermes Box, with its house number in a field of its own as the page reads it.
    const inBox = atShop('HBX_DEPOSITED_BY_DRIVER');
    inBox[0]!.address = { addressType: 'PARCELBOX', firstName: 'Hermes Box', lastName: '0001', street: 'Beispielallee', houseNumber: '7', zipCode: '10115', city: 'Beispielstadt' };
    expect(parseHermesGermanyResponse(inBox, NUMBER).pickup_point).toBe('Hermes Box 0001\nBeispielallee 7\n10115 Beispielstadt');
    // Taken out of the box, the reply keeps the country alone.
    const takenOut = atShop('HBX_COLLECTED_BY_CUSTOMER');
    takenOut[0]!.address = { addressType: 'PARCELBOX', country: 'DEU' };
    expect(parseHermesGermanyResponse(takenOut, NUMBER).pickup_point).toBeUndefined();
    // A booked shop the parcel never reached, and addresses that are not a shop.
    expect(parseHermesGermanyResponse(atShop('DELIVERED_NEIGHBOUR'), NUMBER).pickup_point).toBeUndefined();
    expect(parseHermesGermanyResponse(atShop('SORTED'), NUMBER).pickup_point).toBeUndefined();
    const shop = 'Beispielweg 1\n10115 Beispielstadt';
    for (const [addressType, name, address] of [['HOMEDELIVERY', 'Example Kiosk', shop], ['NEIGHBOUR', 'Example Kiosk', shop], ['DROPOFF', undefined, shop]] as const) {
      const payload = atShop('PARCELSHOP_READY_FOR_COLLECTION');
      payload[0]!.address = { ...(payload[0]!.address as object), addressType };
      const result = parseHermesGermanyResponse(payload, NUMBER);
      expect(result.pickup_point).toBeUndefined();
      expect([result.receiver_name, result.receiver_address, result.signed_by]).toEqual([name, address, undefined]);
    }
  });

  it('keeps a stored Hermes scan by its instant and status code when its stage changes', () => {
    expect(sameInstantIdentityPolicy('hermes-de')).toEqual({
      sourceCarrierId: 'hermes-de', storedSources: ['hermes-de'], requireProviderCode: true,
    });
  });

  it.each([403, 404, 429, 503])('classifies HTTP %i without hiding outages', async (status) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status }));
    await expect(new HermesGermanyTracker().fetch(NUMBER)).rejects.toMatchObject({
      status, name: status === 404 ? 'HermesGermanyTrackingError' : 'UpstreamHttpError',
    });
  });

  it('takes a reference\'s parcel when tracking, not when recognizing', async () => {
    const reply = () => new Response(JSON.stringify([{ barcode: '01234567890128', parcelProgress: [
      { parcelStatus: 'PARCELSHOP_DROP_OFF', timestamp: '2026-09-02T09:00:00Z' },
    ] }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply());
    const hermes = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(hermes.track({ number: '60000000000001' }, {})).resolves.toMatchObject({ canonical_tracking_number: '01234567890128' });
    await expect(hermes.recognize!('60000000000001')).rejects.toMatchObject({ kind: 'schema' });
    await expect(hermes.recognize!('001234567890128')).resolves.toMatchObject({ known: true });
  });

  it('records each request as a step, a recognition ask among them', async () => {
    const replies = [new Response(JSON.stringify(delivered())), new Response('', { status: 404 })];
    const fetcher = vi.fn<typeof fetch>(async () => replies.shift()!);
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const hermes = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder });
    expect(hermes.recordsSteps).toBe(true);
    await expect(hermes.recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(hermes.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(recorder.step.mock.calls.map(([event]) => [event.carrier, event.step, event.outcome]))
      .toEqual([['hermes-de', 'direct', 'ok'], ['hermes-de', 'direct', 'not_found']]);
    expect(recorder.lookup).toHaveBeenCalledTimes(2);
  });

  it('answers a number Hermes does not issue without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new HermesGermanyTracker({ fetcher }).fetch('1234')).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER }).recognize!('1234'))
      .resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
