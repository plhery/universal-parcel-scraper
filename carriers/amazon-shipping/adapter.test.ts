import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AmazonShippingNotFoundError,
  AmazonShippingTracker,
  amazonShippingTimezone,
  amazonShippingTrackingApiUrl,
  amazonShippingTrackingUrl,
  normalizeAmazonShippingTrackingNumber,
  parseAmazonShippingTrackingResponse,
} from './adapter.js';
import { amazonShippingStatus, classifyStatus } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const TRACKING_NUMBER = 'FR9999999981';

const fixture = (name: string): Record<string, unknown> => JSON.parse(
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
) as Record<string, unknown>;
const deliveredFixture = () => fixture('delivered');
const notFoundFixture = () => fixture('not-found');
const historyExpiredFixture = () => fixture('history-expired');
/** The delivered parcel earlier that day: its out-for-delivery scan names the delivery centre's arrival. */
const outForDeliveryFixture = () => {
  const value = deliveredFixture();
  const progress = JSON.parse(String(value.progressTracker)) as Record<string, unknown>;
  progress.summary = {
    status: 'OutForDelivery',
    metadata: { trackingStatus: { stringValue: 'OUT_FOR_DELIVERY' }, expectedDeliveryDate: { date: 'Aug 11, 2026, 6:00:00 PM' } },
    containerStatusTags: ['OUT_FOR_DELIVERY'],
  };
  value.progressTracker = JSON.stringify(progress);
  const history = JSON.parse(String(value.eventHistory)) as { eventHistory: Record<string, unknown>[] };
  history.eventHistory = [...history.eventHistory.slice(0, 2), {
    eventCode: 'OutForDelivery',
    subReasonCode: 'NONE',
    statusSummary: { localisedStringId: 'swa_rex_detail_arrived_at_delivery_Center' },
    eventTime: 'Aug 11, 2026, 8:05:00 AM',
    location: { city: 'Paris', stateProvince: 'Île-de-France', countryCode: 'FR' },
  }];
  value.eventHistory = JSON.stringify(history);
  return value;
};
const PARIS = { city: 'Paris', stateProvince: 'Île-de-France', countryCode: 'FR' };
/** The out-for-delivery parcel with a summary of its own and later scans. */
const outForDeliveryWith = (summary: Record<string, unknown>, ...scans: Record<string, unknown>[]) => {
  const value = outForDeliveryFixture();
  const progress = JSON.parse(String(value.progressTracker)) as Record<string, unknown>;
  progress.summary = summary;
  value.progressTracker = JSON.stringify(progress);
  const history = JSON.parse(String(value.eventHistory)) as { eventHistory: Record<string, unknown>[] };
  history.eventHistory.push(...scans);
  value.eventHistory = JSON.stringify(history);
  return value;
};
const scan = (eventCode: string, localisedStringId: string, eventTime: string, location: Record<string, unknown> = PARIS) => ({
  eventCode, statusSummary: { localisedStringId }, eventTime, location,
});
const capabilities = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

afterEach(() => vi.restoreAllMocks());

describe('Amazon Shipping France input', () => {
  it('normalizes the documented FR plus ten-digit format and builds official URLs', () => {
    expect(normalizeAmazonShippingTrackingNumber(' fr99 9999-9981 '))
      .toBe(TRACKING_NUMBER);
    expect(amazonShippingTrackingUrl(TRACKING_NUMBER))
      .toBe(`https://track.amazon.fr/tracking/${TRACKING_NUMBER}`);
    expect(amazonShippingTrackingApiUrl(TRACKING_NUMBER))
      .toBe(`https://track.amazon.fr/api/tracker/${TRACKING_NUMBER}`);
  });

  it('rejects malformed and injectable identifiers', () => {
    for (const value of [
      'FR123456789',
      'FR12345678901',
      'ZZ1234567890',
      'TBA12345678901',
      'TBA1234567890123',
      'TBAU12345678',
      'TBAU1234567890',
      'FR123456789A',
      'FR9999999981?admin=true',
      'FR123456789É',
    ]) {
      expect(() => normalizeAmazonShippingTrackingNumber(value)).toThrow('European country prefix');
      expect(() => normalizeAmazonShippingTrackingNumber(value)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Amazon Shipping France status normalization', () => {
  it.each([
    ['CREATION_CONFIRMED', 'pending'],
    ['PICKUP_DONE', 'in_transit'],
    ['IN_TRANSIT', 'in_transit'],
    ['OUT_FOR_DELIVERY', 'out_for_delivery'],
    ['HOLD_FOR_PICKUP', 'out_for_delivery'],
    ['DELIVERED', 'delivered'],
    ['DELAYED_AND_EDD_UPDATED', 'in_transit'],
    ['DELIVERY_ATTEMPTED', 'exception'],
    ['UNDELIVERABLE_DAMAGED', 'exception'],
    ['RETURNED_TO_SENDER', 'exception'],
    ['NEW_PROVIDER_STATUS', 'unknown'],
    ['CustomerUpdate', 'unknown'],
  ] as const)('maps %s to %s', (value, expected) => {
    expect(amazonShippingStatus(value)).toBe(expected);
  });

  it.each([
    // A door attempt, after which Amazon tries again.
    ['DELIVERY_ATTEMPTED', 'failed_attempt'],
    ['NTH_DELIVERY_ATTEMPTED_WITH_DATE_NOT_TODAY', 'failed_attempt'],
    // Amazon gave the delivery up, whatever the scan before it.
    ['UNDELIVERABLE', 'exception'],
    ['UNDELIVERABLE_UNABLE_TO_LOCATE', 'exception'],
    ['UNDELIVERABLE_ON_RETURN_UNDELIVERABLE', 'exception'],
    ['UNDELIVERABLE_DAMAGED', 'exception'],
    // The parcel goes back to its sender, who has it only once it is returned.
    ['RETURNING_UNDELIVERABLE', 'exception'],
    ['RETURNING_REJECTED', 'exception'],
    ['ReadyForReturn', 'exception'],
    ['RETURNED_DAMAGED', 'returned'],
    ['RETURNED_TO_SENDER', 'returned'],
    // Lost on the way back: the sender never gets it.
    ['LOST_ON_RETURN', 'exception'],
    // The event codes and statuses of Amazon Shipping's own list.
    ['ReadyForReceive', 'registered'],
    ['PreTransit', 'registered'],
    ['PickupDone', 'accepted'],
    ['ArrivedAtCarrierFacility', 'in_transit'],
    ['AvailableForPickup', 'ready_for_pickup'],
    ['AwaitingCustomerPickup', 'ready_for_pickup'],
    ['PickupCancelled', 'exception'],
  ] as const)('stages %s %s', (value, stage) => {
    expect(classifyStatus(value).stage).toBe(stage);
  });
});

describe('Amazon Shipping France response normalization', () => {
  it('sorts the scans, keeps the recipient and names the shop, and discards the facility street, contact and proof fields', () => {
    const result = parseAmazonShippingTrackingResponse(deliveredFixture());

    expect(result).toEqual({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered',
      last_update: '2026-08-11T16:31:56Z',
      expected_delivery: null,
      delivered_at: '2026-08-11T16:31:56Z',
      timezone: 'Europe/Paris',
      sender_name: 'PRIVATE MERCHANT',
      receiver_name: 'Jane Example',
      receiver_address: "1 rue de l'Exemple\n99999",
      events: [{
        time: '2026-08-11T16:31:56Z',
        description: 'Delivered',
        stage: 'delivered',
        provider_code: 'Delivered',
      }, {
        time: '2026-08-10T22:10:16Z',
        location: 'Paris, Île-de-France, FR, 75999',
        description: 'Departed facility',
        stage: 'in_transit',
        provider_code: 'Departed',
      }, {
        time: '2026-08-07T23:51:15Z',
        description: 'Shipment information received',
        stage: 'registered',
        provider_code: 'CreationConfirmed',
      }],
    });
    const serialized = JSON.stringify(result);
    for (const privateValue of [
      'PRIVATE STREET',
      'private@example.test',
      'PRIVATE DELIVERY IMAGE',
    ]) expect(serialized).not.toContain(privateValue);
  });

  it('names the shop as the page does, who took the parcel and where it was left, for its owner', () => {
    const delivered = { ...deliveredFixture(), shipperDetails: { shipperName: 'Example Shop', shipperId: '1' },
      deliveryLocationDetails: { deliveryLocation: 'DELIVERED_TO_NEIGHBOR' }, recipientDetails: { recipientName: 'Alex Invented' } };
    const result = parseAmazonShippingTrackingResponse(delivered);
    expect(result).toMatchObject({ sender_name: 'Example Shop', signed_by: 'Alex Invented', delivery_note: 'With a neighbour' });
    expect(viewerText(result)).not.toMatch(/Alex Invented|neighbour|Jane Example|Exemple/);
    // A return's shop is where it goes, an unknown place names nothing and a parcel on its way was left nowhere.
    expect(parseAmazonShippingTrackingResponse({ ...delivered, shipmentProfileType: 'RETURN_PROFILE' })).not.toHaveProperty('sender_name');
    expect(parseAmazonShippingTrackingResponse({ ...delivered, deliveryLocationDetails: { deliveryLocation: 'DELIVERED_TO_MOON' } })).not.toHaveProperty('delivery_note');
    const onTheWay = parseAmazonShippingTrackingResponse({ ...outForDeliveryFixture(), deliveryLocationDetails: delivered.deliveryLocationDetails, recipientDetails: delivered.recipientDetails });
    expect(onTheWay).not.toHaveProperty('delivery_note');
    expect(onTheWay).not.toHaveProperty('signed_by');
  });

  it('covers every capability declared in carrier.json', () => {
    expect(capabilities).toEqual(['history', 'location', 'eta', 'provider_code', 'delivered_at', 'delivery_note', 'sender_name', 'signed_by']);
    const result = parseAmazonShippingTrackingResponse(deliveredFixture());
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.events?.some((event) => event.provider_code)).toBe(true);
    expect(parseAmazonShippingTrackingResponse(outForDeliveryFixture()).expected_delivery).toBe('2026-08-11');
    expect(result.delivered_at).toBe(result.events?.[0]?.time);
    const taken = parseAmazonShippingTrackingResponse({ ...deliveredFixture(), shipperDetails: { shipperName: 'Example Shop' },
      deliveryLocationDetails: { deliveryLocation: 'DELIVERED_TO_NEIGHBOR' }, recipientDetails: { recipientName: 'Alex Invented' } });
    for (const field of ['delivery_note', 'sender_name', 'signed_by'] as const) expect(taken[field], field).toBeTruthy();
  });

  it('words an out-for-delivery scan by its code, and drops the estimate once delivered', () => {
    const result = parseAmazonShippingTrackingResponse(outForDeliveryFixture());
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'out_for_delivery',
      last_status_text: 'Out for delivery',
      expected_delivery: '2026-08-11',
    });
    expect(result.events?.[0]).toEqual({
      time: '2026-08-11T08:05:00Z',
      location: 'Paris, Île-de-France, FR',
      description: 'Out for delivery',
      stage: 'out_for_delivery',
      provider_code: 'OutForDelivery',
    });
    expect(result).not.toHaveProperty('delivered_at');
    const arrival = outForDeliveryFixture();
    const history = JSON.parse(String(arrival.eventHistory)) as { eventHistory: Record<string, unknown>[] };
    history.eventHistory[2]!.eventCode = 'Received';
    arrival.eventHistory = JSON.stringify(history);
    expect(parseAmazonShippingTrackingResponse(arrival).events?.[0]).toMatchObject({
      description: 'Arrived at delivery center', stage: 'in_transit', provider_code: 'Received',
    });
    expect(parseAmazonShippingTrackingResponse(deliveredFixture()).expected_delivery).toBeNull();
  });

  it('words the final hub as the delivery center it is', () => {
    const hub = outForDeliveryFixture();
    const history = JSON.parse(String(hub.eventHistory)) as { eventHistory: Record<string, unknown>[] };
    history.eventHistory[2] = scan('Received', 'swa_rex_arrived_at_final_hub', 'Aug 11, 2026, 5:48:16 AM');
    hub.eventHistory = JSON.stringify(history);
    expect(parseAmazonShippingTrackingResponse(hub).events?.[0]).toEqual({
      time: '2026-08-11T05:48:16Z', location: 'Paris, Île-de-France, FR',
      description: 'Arrived at delivery center', stage: 'in_transit', provider_code: 'Received',
    });
  });

  it('leaves out a region Amazon does not know', () => {
    const hub = outForDeliveryFixture();
    const history = JSON.parse(String(hub.eventHistory)) as { eventHistory: Record<string, unknown>[] };
    history.eventHistory[2] = scan('Received', 'swa_rex_arrived_at_final_hub', 'Aug 11, 2026, 5:48:16 AM',
      { city: 'Exampleville', stateProvince: 'N/A', countryCode: 'ES' });
    hub.eventHistory = JSON.stringify(history);
    expect(parseAmazonShippingTrackingResponse(hub).events?.[0]?.location).toBe('Exampleville, ES');
  });

  it('writes Île-de-France the one way however a facility record spells it', () => {
    for (const region of ['lle-de-France', 'Ile-de-France', 'Île-de-France']) {
      const hub = outForDeliveryFixture();
      const history = JSON.parse(String(hub.eventHistory)) as { eventHistory: Record<string, unknown>[] };
      history.eventHistory[2] = scan('Received', 'swa_rex_arrived_at_final_hub', 'Aug 11, 2026, 5:48:16 AM',
        { city: 'Exampleville', stateProvince: region, countryCode: 'FR' });
      hub.eventHistory = JSON.stringify(history);
      expect(parseAmazonShippingTrackingResponse(hub).events?.[0]?.location).toBe('Exampleville, Île-de-France, FR');
    }
  });

  it('keeps a parcel out for delivery when the van leaves the station', () => {
    const summary = {
      status: 'Departed', metadata: { trackingStatus: { stringValue: 'OUT_FOR_DELIVERY' } }, containerStatusTags: ['OUT_FOR_DELIVERY'],
    };
    const departed = scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 8:05:04 AM');
    const result = parseAmazonShippingTrackingResponse(outForDeliveryWith(summary, departed));
    expect(result).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery',
      last_update: '2026-08-11T08:05:04Z',
    });
    expect(result.events?.slice(0, 2)).toEqual([
      {
        time: '2026-08-11T08:05:04Z', location: 'Paris, Île-de-France, FR',
        description: 'Departed facility', stage: 'out_for_delivery', provider_code: 'Departed',
      },
      {
        time: '2026-08-11T08:05:00Z', location: 'Paris, Île-de-France, FR',
        description: 'Out for delivery', stage: 'out_for_delivery', provider_code: 'OutForDelivery',
      },
    ]);
    // A US number's scans read the same clock.
    expect(parseAmazonShippingTrackingResponse(outForDeliveryWith(summary, departed), null).events?.[0])
      .toMatchObject({ time: '2026-08-11T08:05:04Z', stage: 'out_for_delivery' });
    // A summary whose only signal repeats the departure's code defers to the scan.
    expect(parseAmazonShippingTrackingResponse(outForDeliveryWith({ status: 'Departed', metadata: {} }, departed)))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });

    // A departure from another place, from an unnamed one, hours later, or after the parcel came back, is a journey on.
    for (const later of [
      scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 8:05:04 AM', { city: 'Lyon', countryCode: 'FR' }),
      scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 8:05:04 AM', {}),
      scan('Departed', 'swa_rex_detail_departed', 'Aug 13, 2026, 8:05:04 AM'),
    ]) {
      expect(parseAmazonShippingTrackingResponse(outForDeliveryWith(summary, later)).events?.[0])
        .toMatchObject({ description: 'Departed facility', stage: 'in_transit' });
    }
    const twice = parseAmazonShippingTrackingResponse(outForDeliveryWith(summary, departed,
      scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 8:30:00 AM')));
    expect(twice.events?.slice(0, 2).map((event) => event.stage)).toEqual(['in_transit', 'out_for_delivery']);
    const back = parseAmazonShippingTrackingResponse(outForDeliveryWith({ status: 'Departed', metadata: {} },
      scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 11, 2026, 6:10:00 PM'),
      scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 9:40:00 PM')));
    expect(back).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(back.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'out_for_delivery', 'in_transit', 'registered']);
    expect(parseAmazonShippingTrackingResponse(deliveredFixture()).events?.[1])
      .toMatchObject({ provider_code: 'Departed', stage: 'in_transit' });
  });

  it('keeps scans of one instant in the tracker\'s order, whichever way it lists them', () => {
    const tied = outForDeliveryWith({ status: 'Departed', metadata: {} },
      scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 11, 2026, 6:10:00 PM'),
      scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 6:10:00 PM'));
    const reversed = { ...tied, eventHistory: JSON.stringify({ eventHistory: (JSON.parse(String(tied.eventHistory)) as { eventHistory: unknown[] }).eventHistory.reverse() }) };
    for (const value of [tied, reversed]) {
      expect(parseAmazonShippingTrackingResponse(value).events?.slice(0, 2).map((event) => event.provider_code)).toEqual(['Departed', 'Received']);
    }
  });

  it('reads an undeliverable parcel going back as Amazon does, with no day due', () => {
    const LYON = { city: 'Lyon', countryCode: 'FR' };
    const ready = (eventTime: string, location: Record<string, unknown> = PARIS) => ({
      eventCode: 'ReadyForReturn', statusSummary: {}, eventTime, location,
    });
    const goingBack = (trackingStatus: string, status: string) => outForDeliveryWith({
      status,
      metadata: { trackingStatus: { stringValue: trackingStatus }, expectedDeliveryDate: { date: 'Aug 11, 2026, 6:00:00 PM' } },
    },
    scan('DeliveryAttempted', 'swa_rex_detail_delivery_attempted', 'Aug 11, 2026, 4:00:00 PM'),
    // Back at the station: the arrival, Amazon giving up and the return, in one second.
    scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 12, 2026, 6:00:00 PM'),
    scan('Undeliverable', 'swa_rex_detail_undeliverable', 'Aug 12, 2026, 6:00:00 PM'),
    ready('Aug 12, 2026, 6:00:00 PM'),
    scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 12, 2026, 7:00:00 PM', LYON),
    ready('Aug 12, 2026, 7:00:00 PM', LYON),
    // Amazon lists the arrival and the return again within two minutes, and the departure 3 seconds apart.
    scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 12, 2026, 7:01:27 PM', LYON),
    ready('Aug 12, 2026, 7:01:27 PM', LYON),
    scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 12, 2026, 7:01:51 PM', LYON),
    scan('Departed', 'swa_rex_detail_departed', 'Aug 13, 2026, 8:59:57 PM', LYON),
    scan('Departed', 'swa_rex_detail_departed', 'Aug 13, 2026, 9:00:00 PM', LYON),
    // Amazon still marks the parcel undeliverable on its way back.
    scan('Undeliverable', 'swa_rex_detail_undeliverable', 'Aug 13, 2026, 9:00:00 PM', LYON));

    const returning = parseAmazonShippingTrackingResponse(goingBack('RETURNING_UNDELIVERABLE', 'Undeliverable'));
    expect(returning).toMatchObject({
      status: 'exception', current_stage: 'exception', return_state: 'under_way', last_status_text: 'Returning to sender', expected_delivery: null,
    });
    const read = (code: string) => returning.events?.filter((event) => event.provider_code === code)
      .map(({ time, description, stage, return_state }) => [time, description, stage, ...(return_state ? [return_state] : [])]);
    expect(read('DeliveryAttempted')).toEqual([['2026-08-11T16:00:00Z', 'Delivery issue', 'failed_attempt']]);
    // Amazon gives the delivery up once; on the way back the word is the return's reason.
    expect(read('Undeliverable')).toEqual([
      ['2026-08-13T21:00:00Z', 'Undeliverable', 'exception', 'under_way'],
      ['2026-08-12T18:00:00Z', 'Undeliverable', 'exception'],
    ]);
    // The first of each repeat stands for it.
    const since12 = (code: string) => read(code)?.filter(([time]) => String(time) >= '2026-08-12').map(([time]) => time);
    expect(since12('Departed')).toEqual(['2026-08-13T20:59:57Z']);
    expect(since12('Received')).toEqual(['2026-08-12T19:00:00Z', '2026-08-12T18:00:00Z']);
    // The return is a scan of its own, beside the arrival it shares a second and a place with.
    expect(read('ReadyForReturn')).toEqual([
      ['2026-08-12T19:00:00Z', 'Returning to sender', 'exception', 'under_way'],
      ['2026-08-12T18:00:00Z', 'Returning to sender', 'exception', 'under_way'],
    ]);
    expect(returning.events?.some((event) => event.description === 'Amazon Shipping update')).toBe(false);

    expect(read('Departed')?.[0]).toEqual(['2026-08-13T20:59:57Z', 'Departed facility', 'exception', 'under_way']);

    // A summary saying undeliverable after the return names why the parcel goes back.
    expect(parseAmazonShippingTrackingResponse(goingBack('UNDELIVERABLE', 'Undeliverable'))).toMatchObject({
      status: 'exception', current_stage: 'exception', return_state: 'under_way', last_status_text: 'Returning to sender', expected_delivery: null,
    });
    // Before any return, it is Amazon giving the delivery up.
    expect(parseAmazonShippingTrackingResponse(outForDeliveryWith({
      status: 'Undeliverable',
      metadata: { trackingStatus: { stringValue: 'UNDELIVERABLE' }, expectedDeliveryDate: { date: 'Aug 11, 2026, 6:00:00 PM' } },
    },
    scan('DeliveryAttempted', 'swa_rex_detail_delivery_attempted', 'Aug 11, 2026, 4:00:00 PM'),
    scan('Undeliverable', 'swa_rex_detail_undeliverable', 'Aug 12, 2026, 6:00:00 PM')))).toMatchObject({
      status: 'exception', current_stage: 'exception', last_status_text: 'Undeliverable', expected_delivery: null,
    });
    // A door attempt keeps the day Amazon names.
    expect(parseAmazonShippingTrackingResponse(goingBack('DELIVERY_ATTEMPTED', 'DeliveryAttempted'))).toMatchObject({
      status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Delivery issue', expected_delivery: '2026-08-11',
    });
  });

  it("reads the delivery that ends a return as the sender's", () => {
    const back = (...later: Record<string, unknown>[]) => parseAmazonShippingTrackingResponse(outForDeliveryWith({
      status: 'Delivered', metadata: { trackingStatus: { stringValue: 'DELIVERED' } },
    },
    scan('Undeliverable', 'swa_rex_detail_undeliverable', 'Aug 12, 2026, 6:00:00 PM'),
    { eventCode: 'ReadyForReturn', statusSummary: {}, eventTime: 'Aug 12, 2026, 6:00:00 PM', location: PARIS }, ...later));
    const delivery = scan('Delivered', 'swa_rex_detail_delivered', 'Aug 14, 2026, 9:00:00 AM', { city: 'Lyon', countryCode: 'FR' });
    const returned = back(delivery);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to sender', expected_delivery: null });
    expect(returned).not.toHaveProperty('delivered_at');
    expect(returned.events?.[0]).toMatchObject({ stage: 'returned', description: 'Returned to sender', provider_code: 'Delivered' });
    // Delivered from the station it never left, the parcel reached its recipient.
    expect(back({ ...delivery, location: PARIS })).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-08-14T09:00:00Z' });
  });

  it('takes a return label for no movement', () => {
    const summary = { status: 'Delivered', metadata: { trackingStatus: { stringValue: 'DELIVERED' } } };
    const result = parseAmazonShippingTrackingResponse(outForDeliveryWith(summary,
      scan('Delivered', 'swa_rex_detail_delivered', 'Aug 11, 2026, 11:20:00 AM'),
      { eventCode: 'ReturnInitiated', statusSummary: {}, eventTime: 'Aug 13, 2026, 9:00:00 AM', location: {} }));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-08-11T11:20:00Z' });
    expect(result.events?.[0]).toMatchObject({ description: 'Return label created', stage: 'delivered', stage_source: 'none' });
  });

  it('takes a delivered summary only when a scan says delivered', () => {
    const summary = {
      status: 'Delivered', metadata: { trackingStatus: { stringValue: 'DELIVERED' } }, containerStatusTags: ['DELIVERED'],
    };
    const departed = scan('Departed', 'swa_rex_detail_departed', 'Aug 11, 2026, 9:40:00 PM');
    const received = scan('Received', 'swa_rex_arrived_at_sort_center', 'Aug 11, 2026, 6:10:00 PM');
    const result = parseAmazonShippingTrackingResponse(outForDeliveryWith(summary, received, departed));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-08-11T21:40:00Z' });
    expect(result).not.toHaveProperty('delivered_at');
    // The delivery scan settles it, and a summary with no scans to weigh it against stands.
    expect(parseAmazonShippingTrackingResponse(outForDeliveryWith(summary,
      scan('Delivered', 'swa_rex_detail_delivered', 'Aug 11, 2026, 11:20:00 AM'))))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-08-11T11:20:00Z' });
    const scanless = outForDeliveryFixture();
    scanless.eventHistory = JSON.stringify({ eventHistory: [] });
    const progress = JSON.parse(String(scanless.progressTracker)) as Record<string, unknown>;
    scanless.progressTracker = JSON.stringify({ ...progress, summary });
    expect(parseAmazonShippingTrackingResponse(scanless)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('tells why a delivery failed or was given up', () => {
    const at = (code: string, time: string, subReasonCode?: unknown) => ({ ...scan(code, `swa_rex_detail_${code}`, time), subReasonCode });
    const read = (status: string, reasonCode: unknown, ...scans: Record<string, unknown>[]) => parseAmazonShippingTrackingResponse(
      outForDeliveryWith({ status, metadata: { trackingStatus: { stringValue: status }, reasonCode } }, ...scans));
    const closed = at('DeliveryAttempted', 'Aug 11, 2026, 4:00:00 PM', 'BUSINESS_CLOSED');
    const attempted = read('DELIVERY_ATTEMPTED', undefined, closed);
    expect(attempted).toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'The business was closed' });
    expect(attempted.events?.[0]).toMatchObject({ description: 'Delivery issue' });
    expect(attempted.events?.[0]).not.toHaveProperty('original_description');
    // A customer's update after it changes nothing about it.
    expect(read('DELIVERY_ATTEMPTED', undefined, closed, at('CustomerUpdate', 'Aug 11, 2026, 5:00:00 PM')))
      .toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'The business was closed' });
    // A later attempt that gives no reason is not the first one's.
    for (const none of ['NONE', undefined, 7, {}, 'DELIVERY_ATTEMPTED']) {
      expect(read('DELIVERY_ATTEMPTED', undefined, closed, at('DeliveryAttempted', 'Aug 12, 2026, 4:00:00 PM', none))).not.toHaveProperty('waiting_reason');
    }
    expect(read('UNDELIVERABLE', undefined, closed, at('Undeliverable', 'Aug 12, 2026, 4:00:00 PM', 'ADDRESS_NOT_FOUND')))
      .toMatchObject({ current_stage: 'exception', waiting_reason: 'The address was missing or incorrect' });
    // Given up again after it moved on, without a reason.
    const wrong = at('Undeliverable', 'Aug 12, 2026, 4:00:00 PM', 'ADDRESS_NOT_FOUND'), moved = at('Departed', 'Aug 13, 2026, 4:00:00 PM');
    expect(read('UNDELIVERABLE', undefined, wrong, moved, at('Undeliverable', 'Aug 14, 2026, 4:00:00 PM', 'NONE'))).not.toHaveProperty('waiting_reason');
    // Refused at the door, alone or after another attempt, and another attempt failed before the parcel was sent back.
    const refused = at('DeliveryAttempted', 'Aug 12, 2026, 4:00:00 PM', 'REJECTED');
    for (const before of [[], [closed]]) {
      expect(read('DELIVERY_ATTEMPTED', undefined, ...before, refused)).toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'The recipient refused to accept the shipment' });
    }
    expect(read('RETURNING_TO_SENDER', undefined, wrong, moved, at('DeliveryAttempted', 'Aug 14, 2026, 4:00:00 PM', 'CUSTOMER_UNAVAILABLE'),
      at('ReadyForReturn', 'Aug 14, 2026, 6:00:00 PM', 'NONE'))).not.toHaveProperty('waiting_reason');
    // On its way back it keeps the reason it goes back for.
    expect(read('RETURNING_TO_SENDER', undefined, wrong, at('ReadyForReturn', 'Aug 12, 2026, 5:00:00 PM'), moved))
      .toMatchObject({ current_stage: 'exception', waiting_reason: 'The address was missing or incorrect' });
    expect(read('UNDELIVERABLE', { stringValue: 'swa_unable_to_locate_address' }, at('Undeliverable', 'Aug 12, 2026, 4:00:00 PM', 'NONE')))
      .toMatchObject({ waiting_reason: 'The address could not be located' });
    expect(read('RETURNING_TO_SENDER', undefined, at('ReadyForReturn', 'Aug 12, 2026, 4:00:00 PM'), at('Departed', 'Aug 12, 2026, 6:00:00 PM'),
      at('DeliveryAttempted', 'Aug 14, 2026, 4:00:00 PM', 'BUSINESS_CLOSED'))).not.toHaveProperty('waiting_reason');
    // A sender who refuses it there changes nothing about why it went back.
    expect(read('RETURNING_TO_SENDER', undefined, wrong, at('ReadyForReturn', 'Aug 12, 2026, 5:00:00 PM'), moved, at('DeliveryAttempted', 'Aug 14, 2026, 4:00:00 PM', 'REJECTED')))
      .toMatchObject({ waiting_reason: 'The address was missing or incorrect' });
    // Out again since, the summary being ahead of the scans.
    const again = at('OutForDelivery', 'Aug 13, 2026, 8:00:00 AM');
    expect(read('DELIVERY_ATTEMPTED', undefined, closed, again)).not.toHaveProperty('waiting_reason');
    expect(read('UNDELIVERABLE', undefined, refused, again)).not.toHaveProperty('waiting_reason');
    // Back at its station after the attempt, it keeps the reason.
    expect(read('DELIVERY_ATTEMPTED', undefined, closed, moved)).toMatchObject({ waiting_reason: 'The business was closed' });
    // Lost after it moved on.
    for (const before of [wrong, refused]) expect(read('LOST', undefined, before, moved)).not.toHaveProperty('waiting_reason');
    expect(read('IN_TRANSIT', undefined, closed, at('Departed', 'Aug 12, 2026, 4:00:00 PM', 'NONE'))).not.toHaveProperty('waiting_reason');
  });

  it('names where a delivery was left from its detail code', () => {
    const summary = {
      status: 'Delivered', metadata: { trackingStatus: { stringValue: 'DELIVERED' } }, containerStatusTags: ['DELIVERED'],
    };
    const delivered = (subReasonCode: string) => parseAmazonShippingTrackingResponse(outForDeliveryWith(summary, {
      ...scan('Delivered', 'swa_rex_detail_delivered', 'Aug 11, 2026, 11:20:00 AM'), subReasonCode,
    }));
    const letterbox = delivered('DELIVERED_TO_MAIL_SLOT');
    expect(letterbox).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered to the letterbox' });
    expect(letterbox.events?.[0]).toEqual(expect.objectContaining({
      description: 'Delivered to the letterbox', stage: 'delivered', provider_code: 'Delivered',
    }));
    expect(delivered('DELIVERED_TO_NEIGHBOR').last_status_text).toBe('Delivered to a neighbour');
    expect(delivered('DELIVERED_TO_BEHIND_WHEELIE_BIN').last_status_text).toBe('Delivered behind the wheelie bin');
    // Another code says nothing about the place.
    const plain = delivered('NONE');
    expect([plain.last_status_text, plain.events?.[0]?.description]).toEqual(['Delivered', 'Delivered']);
  });

  it('keeps a delayed parcel whose scans show only its label registered', () => {
    const delayed = (eventCodes: string[]) => {
      const value = deliveredFixture();
      value.progressTracker = JSON.stringify({
        summary: { status: 'Delayed', metadata: { trackingStatus: { stringValue: 'DELAYED' } }, containerStatusTags: ['DELAYED'] },
        trackerSource: 'SWA',
      });
      value.eventHistory = JSON.stringify({ trackerSource: 'SWA', eventHistory: eventCodes.map((eventCode, index) => ({
        eventCode, statusSummary: {}, eventTime: `Aug ${7 + index}, 2026, 11:51:15 PM`, location: {},
      })) });
      return parseAmazonShippingTrackingResponse(value);
    };
    expect(delayed(['CreationConfirmed'])).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Delivery delayed' });
    // Once a scan has moved the parcel, the delay reads as transit, as before.
    expect(delayed(['CreationConfirmed', 'PickupDone'])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivery delayed' });
  });

  it("reads the sorting center's receipt right after the label as the acceptance", () => {
    const parcel = (eventCodes: string[]) => {
      const value = deliveredFixture();
      value.progressTracker = JSON.stringify({
        summary: { status: 'InTransit', metadata: { trackingStatus: { stringValue: 'IN_TRANSIT' } } }, trackerSource: 'SWA',
      });
      value.eventHistory = JSON.stringify({ trackerSource: 'SWA', eventHistory: eventCodes.map((eventCode, index) => ({
        eventCode, statusSummary: {}, eventTime: `Aug ${7 + index}, 2026, 11:51:15 PM`, location: {},
      })) });
      return parseAmazonShippingTrackingResponse(value);
    };
    expect(parcel(['CreationConfirmed', 'Received'])).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(parcel(['CreationConfirmed', 'Received', 'Departed']).events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    // After a pickup, or with no label before it, the receipt is on the way.
    expect(parcel(['CreationConfirmed', 'PickupDone', 'Received']).events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    expect(parcel(['Received'])).toMatchObject({ current_stage: 'in_transit' });
  });

  it("keeps the stage of the scan before a customer's update", () => {
    const parcel = (eventCodes: string[], status = 'InTransit') => {
      const value = deliveredFixture();
      value.progressTracker = JSON.stringify({ summary: { status, metadata: {} }, trackerSource: 'SWA' });
      value.eventHistory = JSON.stringify({ trackerSource: 'SWA', eventHistory: eventCodes.map((eventCode, index) => ({
        eventCode,
        statusSummary: eventCode === 'CustomerUpdate' ? { localisedStringId: 'swa_rex_detail_updated_by_customer' } : {},
        eventTime: `Aug ${7 + index}, 2026, 11:51:15 PM`,
        location: {},
      })) });
      return parseAmazonShippingTrackingResponse(value);
    };
    const before = parcel(['CreationConfirmed', 'CustomerUpdate', 'PickupDone']);
    expect(before.events?.map((event) => [event.stage, event.stage_source, event.description])).toEqual([
      ['accepted', undefined, 'Shipment picked up'],
      ['registered', 'none', 'Updated by the customer'],
      ['registered', undefined, 'Shipment information received'],
    ]);
    expect(parcel(['CustomerUpdate', 'PickupDone']).events?.[1]).toMatchObject({ stage: 'registered', stage_source: 'none' });
    expect(parcel(['CreationConfirmed', 'PickupDone', 'Received', 'CustomerUpdate']).events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    // Newest, it decides nothing, even when the summary repeats its code; nor does it hide the sorting center's intake.
    expect(parcel(['CreationConfirmed', 'CustomerUpdate'], 'CustomerUpdate')).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Shipment information received' });
    expect(parcel(['CreationConfirmed', 'CustomerUpdate', 'Received']).events?.map((event) => event.stage)).toEqual(['accepted', 'registered', 'registered']);
  });

  it('uses event history when the summary status is absent', () => {
    const fixtureWithoutSummary = deliveredFixture();
    fixtureWithoutSummary.progressTracker = JSON.stringify({
      summary: { status: null, metadata: {} },
      expectedDeliveryDate: null,
      trackerSource: 'SWA',
    });

    expect(parseAmazonShippingTrackingResponse(fixtureWithoutSummary)).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered',
    });
  });

  it('maps Amazon\'s HTTP 200 not-found payload to a clean 404 error', () => {
    expect(() => parseAmazonShippingTrackingResponse(notFoundFixture()))
      .toThrow(AmazonShippingNotFoundError);
    try {
      parseAmazonShippingTrackingResponse(notFoundFixture());
    } catch (error) {
      expect(error).toMatchObject({
        name: 'AmazonShippingNotFoundError',
        status: 404,
        message: 'Amazon Shipping could not locate the shipment',
      });
    }
  });

  it('treats an Amazon retail order the public tracker refuses as not found', () => {
    expect(() => parseAmazonShippingTrackingResponse({
      progressTracker: JSON.stringify({
        trackerSource: 'SWA',
        summary: { status: null, metadata: {} },
        errors: [{ errorCode: 'ERROR_INVALID_OFF_AMAZON_ORDER', errorMessage: 'INVALID OFF AMAZON ORDER' }],
      }),
      eventHistory: null,
    })).toThrow(AmazonShippingNotFoundError);
  });

  it('rejects malformed and status-free responses instead of inventing a state', () => {
    expect(() => parseAmazonShippingTrackingResponse([]))
      .toThrow('invalid tracking response');
    expect(() => parseAmazonShippingTrackingResponse({ progressTracker: '{' }))
      .toThrow('invalid progress tracker');
    expect(() => parseAmazonShippingTrackingResponse({
      progressTracker: JSON.stringify({ trackerSource: 'SWA', summary: { status: null, metadata: {} } }),
      eventHistory: null,
    })).toThrow('incomplete tracking details');
  });
});

describe('Amazon Shipping France tracker', () => {
  it('fetches the bounded public JSON endpoint with the matching public-page referer', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify(deliveredFixture()),
      { headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(new AmazonShippingTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(amazonShippingTrackingApiUrl(TRACKING_NUMBER));
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      cache: 'no-store',
      redirect: 'error',
      headers: expect.objectContaining({
        Accept: 'application/json',
        Referer: amazonShippingTrackingUrl(TRACKING_NUMBER),
      }),
    });
  });

  it('exercises a valid-shaped wrong number through the real adapter path', async () => {
    const wrongNumber = 'FR0000000000';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify(notFoundFixture()),
      { headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(new AmazonShippingTracker({ timeoutMs: 1_000 }).fetch(wrongNumber))
      .rejects.toMatchObject({
        name: 'AmazonShippingNotFoundError',
        status: 404,
      });
  });

  it('enforces the response-size limit', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', {
      headers: { 'Content-Length': '2000001' },
    }));

    await expect(new AmazonShippingTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toThrow('unexpectedly large response');
  });

  it('reads a web page in place of the tracker reply as inconclusive, never as not found', async () => {
    const page = (body: string) => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      `\n\n\n<html>\n<head>\n<meta name="CSRF-TOKEN" content="synthetic">\n</head>\n<body>${body}</body></html>`,
      { headers: { 'Content-Type': 'text/html;charset=UTF-8' } },
    ));
    page('<div id="root"></div>');
    await expect(new AmazonShippingTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate', message: expect.stringContaining('tracking page') });
    page('<form action="/errors/validateCaptcha"></form>');
    await expect(new AmazonShippingTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
  });

  it('reads a reply that is neither JSON nor a page as a changed reply', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"progressTracker":', {
      headers: { 'Content-Type': 'application/json' },
    }));
    await expect(new AmazonShippingTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'schema', message: expect.stringContaining('invalid tracking JSON') });
  });
});

describe('Amazon Shipping discovery boundaries', () => {
  it.each(['FR', 'DE', 'BE', 'UK', 'IT', 'ES', 'NL', 'AT', 'IE', 'PL', 'SE', 'PT', 'CH'])(
    'supports the %s format', (prefix) => expect(normalizeAmazonShippingTrackingNumber(`${prefix}0000000001`)).toBe(`${prefix}0000000001`),
  );
  it('uses official regional portals and recognizes US numbers', () => {
    expect(amazonShippingTrackingApiUrl('UK9999999980')).toBe('https://track.amazon.co.uk/api/tracker/UK9999999980');
    expect(amazonShippingTrackingApiUrl('IT9999999980')).toContain('track.amazon.it');
    expect(amazonShippingTrackingApiUrl('ES9999999980')).toContain('track.amazon.es');
    expect(amazonShippingTrackingApiUrl('TBA999999999980')).toContain('track.amazon.com/api/tracker/TBA999999999980');
    expect(amazonShippingTrackingApiUrl('BE9999999980')).toContain('track.amazon.fr');
  });
  it('does not mistake an expired shipment placeholder for real movement', () => {
    expect(() => parseAmazonShippingTrackingResponse(historyExpiredFixture()))
      .toThrow('history has expired');
  });
  it('rejects contradictory identity even with usable tracking history', () => {
    expect(() => parseAmazonShippingTrackingResponse({ ...deliveredFixture(), trackingId: 'FR0000000002' }, 'Europe/Paris', 'FR9999999980'))
      .toThrow('different tracking number');
  });
  it('rejects structured identity even when it contains the requested number', () => {
    for (const trackingId of [['FR9999999980'], { value: 'FR9999999980' }]) {
      expect(() => parseAmazonShippingTrackingResponse({ ...deliveredFixture(), trackingId }, 'Europe/Paris', 'FR9999999980'))
        .toThrow('different tracking number');
    }
    expect(parseAmazonShippingTrackingResponse({ ...deliveredFixture(), trackingId: 'FR9999999980' }, 'Europe/Paris', 'FR9999999980').status)
      .toBe('delivered');
  });
  it('reads the tracker clock as UTC on every host, and the estimate on the day of the number country', () => {
    const uk = parseAmazonShippingTrackingResponse(deliveredFixture(), 'Europe/London');
    expect(uk).toMatchObject({ last_update: '2026-08-11T16:31:56Z', timezone: 'Europe/London' });
    expect(parseAmazonShippingTrackingResponse(outForDeliveryFixture(), 'Europe/London').expected_delivery).toBe('2026-08-11');
    const us = parseAmazonShippingTrackingResponse(deliveredFixture(), null);
    expect(us.events?.map((event) => event.time)).toEqual(['2026-08-11T16:31:56Z', '2026-08-10T22:10:16Z', '2026-08-07T23:51:15Z']);
    expect(us).toMatchObject({ last_update: '2026-08-11T16:31:56Z', delivered_at: '2026-08-11T16:31:56Z' });
    expect(us.timezone).toBeUndefined();
    // A US promise for 3 AM is the evening before, in the recipient's zone.
    expect(parseAmazonShippingTrackingResponse(outForDeliveryFixture(), null).expected_delivery).toBeNull();
    const unreadable = deliveredFixture();
    type Row = Record<string, unknown>;
    const history = JSON.parse(String(unreadable.eventHistory)) as { eventHistory: [Row, Row, ...Row[]] };
    history.eventHistory[0].eventTime = 'Aug 7, 2026, 23:51:15 +0200';
    history.eventHistory[1].eventTime = 'sometime in August';
    unreadable.eventHistory = JSON.stringify(history);
    const mixed = parseAmazonShippingTrackingResponse(unreadable, null);
    expect(mixed.events?.find((event) => event.provider_code === 'Departed')).toMatchObject({ provider_time_text: 'sometime in August' });
    expect(mixed.events?.find((event) => event.provider_code === 'CreationConfirmed')).toMatchObject({ provider_time_text: 'Aug 7, 2026, 23:51:15 +0200' });
  });
  it('gives a North American or Australian promise the day every zone of its country reads', () => {
    const promising = (trackingId: string, date: string) => {
      const value = outForDeliveryFixture();
      const progress = JSON.parse(String(value.progressTracker)) as Record<string, unknown>;
      value.progressTracker = JSON.stringify({ ...progress, expectedDeliveryDate: date });
      return parseAmazonShippingTrackingResponse({ ...value, trackingId }, amazonShippingTimezone(trackingId), trackingId);
    };
    // 11 PM Eastern, in winter and in summer: the same evening from Hawaii to New York.
    const us = promising('TBA999999999980', 'Dec 20, 2026, 4:00:00 AM');
    expect(us.expected_delivery).toBe('2026-12-19');
    expect(us.timezone).toBeUndefined();
    expect(promising('TBA999999999980', 'Jul 11, 2026, 3:00:00 AM').expected_delivery).toBe('2026-07-10');
    // Midnight Eastern is the next day in New York and still the evening before in Honolulu.
    expect(promising('TBA999999999980', 'Dec 20, 2026, 5:00:00 AM').expected_delivery).toBeNull();
    // Newfoundland is past midnight when Toronto reads 11 PM.
    expect(promising('TBC999999999980', 'Dec 20, 2026, 4:00:00 AM').expected_delivery).toBeNull();
    expect(promising('TBAU999999980', 'Dec 19, 2026, 2:00:00 AM').expected_delivery).toBe('2026-12-19');
    expect(promising('TBAU999999980', 'Dec 19, 2026, 1:00:00 PM').expected_delivery).toBeNull();
  });
});
