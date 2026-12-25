import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { carrierErrorKind, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import {
  IndiaPostChallengeError,
  IndiaPostTracker,
  indiaPostTrackingUrl,
  normalizeIndiaPostTrackingNumber,
  parseIndiaPostTrack91Result,
  parseIndiaPostTrackingHtml,
} from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';
import { classifyIndiaPostEvent, statusMap } from './status.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { locatePlace } from '../../places/index.js';

// Every identifier, office, pincode and timestamp below is synthetic; both
// numbers are recorded in numbers.json as made-up values with valid check
// digits. Event wordings reuse India Post's own English labels.
const SAMPLE_NUMBER = 'JN999999987IN';
const WRONG_VALID_NUMBER = 'RR999999987IN';
const CSRF_TOKEN = 'fixtureCsrfToken0123456789012345';
const DELIVERED = JSON.parse(
  readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'),
) as { tracking_status: string; tracking_events: Array<Record<string, unknown>> };
const EXPORT_CUSTOMS = JSON.parse(
  readFileSync(new URL('./fixtures/export-customs.json', import.meta.url), 'utf8'),
) as { synced_at: string; tracking_events: Array<Record<string, unknown>> };
const FLIGHT_LEGS = JSON.parse(
  readFileSync(new URL('./fixtures/flight-legs.json', import.meta.url), 'utf8'),
) as { synced_at: string; tracking_events: Array<Record<string, unknown>> };
const INBOUND = JSON.parse(
  readFileSync(new URL('./fixtures/inbound.json', import.meta.url), 'utf8'),
) as { synced_at: string; tracking_events: Array<Record<string, unknown>> };
const INBOUND_CODES = JSON.parse(
  readFileSync(new URL('./fixtures/inbound-codes.json', import.meta.url), 'utf8'),
) as { synced_at: string; tracking_events: Array<Record<string, unknown>> };
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function componentSnapshot(trackingNumber: string, status: string): string {
  return JSON.stringify({
    data: {
      consignment_number: trackingNumber,
      status: [status, { class: 'App\\Enums\\ConsignmentFormStatus', s: 'enm' }],
    },
    memo: { name: 'track-consignment' },
    checksum: 'unit-test-checksum',
  });
}

function trackingHistoryHtml(
  trackingNumber = SAMPLE_NUMBER,
  events: Array<Record<string, unknown>> = structuredClone(DELIVERED.tracking_events),
  syncedAt?: string,
): string {
  const request = JSON.stringify({
    id: 'public-request',
    ...(syncedAt ? { synced_at: syncedAt } : {}),
    tracking_status: 'Completed',
    tracking_events: events,
  });
  return `
    <div>
      <input id="consignment_search" value="${trackingNumber}">
      <div tracking-request="${escapeAttribute(request)}"></div>
    </div>
  `;
}

// MySpeedPost's collapsible booking cards: a heading, then label and value pairs.
function bookingCard(title: string, fields: Record<string, string>): string {
  const pairs = Object.entries(fields).map(([label, value]) => `
    <div class="pr-3">
      <p class="mb-0.5 font-semibold uppercase">
        ${label}
      </p>
      <p class="font-semibold">
        ${value}
      </p>
    </div>`).join('');
  return `
    <div x-data="{ open: false }" class="rounded-2xl">
      <button type="button" @click="open = !open">
        <h3 class="flex"><span class="block h-4 w-1.5"></span><span>${title}</span></h3>
      </button>
      <div x-show="open" x-transition.origin.top><div class="grid grid-cols-2">${pairs}</div></div>
    </div>`;
}

function bookingCards(destination: string): string {
  return bookingCard('Origin', {
    'Booking Office': 'Example GPO', 'Origin Pincode': '110001', 'City / District': 'Example City',
    State: 'Example State', Country: 'INDIA',
  }) + bookingCard('Destination', { Country: destination });
}

function takeOff(trackedAt: string, office: string, eventType = 'AircraftTakeOff'): Record<string, unknown> {
  return { tracked_at: trackedAt, event: 'AIRCRAFT_DEPARTURE', event_type: eventType, office, pincode: '', remarks: '' };
}

function pageHtml(
  trackingNumber: string,
  status: string,
  content = '',
): string {
  return `
    <html><head><meta name="csrf-token" content="${CSRF_TOKEN}"></head><body>
      <div wire:snapshot="${escapeAttribute(componentSnapshot(trackingNumber, status))}"></div>
      ${content}
    </body></html>
  `;
}

function livewireResponse(
  trackingNumber: string,
  status: string,
  effects: Record<string, unknown> = {},
): Response {
  return new Response(JSON.stringify({
    components: [{ snapshot: componentSnapshot(trackingNumber, status), effects }],
  }), { headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => vi.restoreAllMocks());

// track91's events, rendered in the zone asked (here Europe/Zurich), newest first.
function track91Result(trackingNumber = SAMPLE_NUMBER): Record<string, unknown> {
  const event = (trackedAt: string, code: string, office: string, remarks: string | null = null) => ({
    event_code: 'in_transit', event: code, tracked_at: trackedAt, location: { address: office }, remarks,
  });
  return {
    provider_code: 'india-post', tracking_number: trackingNumber, success: true, tracked_at: '2026-07-20T01:00:00+01:00',
    events: [
      event('2026-07-19T09:34:00+01:00', 'ITEM_RECEIVE', 'EXAMPLE EMS'),
      event('2026-07-18T05:56:00+01:00', 'MAIL_ARRIVED', 'Office - SGSIN', 'Flight No: ZZ0102 (From SGSIN To AUSYD)'),
      event('2026-07-16T13:07:00+01:00', 'UPLIFT', 'Office - BOM', 'Flight No: ZZ0101 (From BOM To SIN)'),
      event('2026-07-15T06:05:37+01:00', 'ITEM_RECEIVE', 'EXAMPLE FOREIGN EMS'),
      event('2026-07-14T10:01:24+01:00', 'ITEM_BOOK', 'EXAMPLE FOREIGN POST OFFICE'),
    ],
  };
}

function track91Snapshot(trackingNumber: string, data: Record<string, unknown>): string {
  return JSON.stringify({ data: { trackingNumber, result: null, workerPolling: false, ...data }, memo: { name: 'tracking.tracker' } });
}

it('reads export-customs entry and exit under the same event type as the export clearance, in transit', () => {
  expect(classifyIndiaPostEvent('ExportCustoms', 'Out of Export Customs').stage).toBe('in_transit');
  expect(classifyIndiaPostEvent('ExportCustoms', 'Sent to Export Customs').stage).toBe('in_transit');
  expect(classifyIndiaPostEvent('CUSTOM_RECEIVE', 'Received at customs').stage).toBe('customs');
});

it('reads the movement codes seen since as transit, no longer unknown', () => {
  for (const [code, wording] of [
    ['BagReceived', 'Bag Received for Forwarding'], ['BagReceived', 'Bag Received'],
    ['BagUnloaded', 'Bag unloaded at destination Airport'], ['SendItemToDomestic', 'Send item to domestic location (Inb)'],
    ['ItemTransfered', 'Transfer to OOE (Otb)'], ['AssignedToLoadPlan', 'Assigned to load plan'],
    ['TransportLegCompleted', 'Transport Leg Completed'],
    ['BAG_OPEN', 'Bag Open'], ['ITEM_REDIRECT', 'Item Redirect'], ['ItemRedirect', 'Item Redirected'],
  ]) expect(classifyIndiaPostEvent(code, wording)).toEqual({ status: 'in_transit', stage: 'in_transit' });
});

it('reads a bulk bag sent out to an office as transit, and the item sent out as the round', () => {
  expect(classifyIndiaPostEvent('OutForDelivery', 'Bulk Bag Out For Delivery')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  expect(statusMap.stage('OutForDelivery', 'bulk bag out for delivery')).toBe('in_transit');
  expect(classifyIndiaPostEvent('OutForDelivery', 'Out For Delivery').stage).toBe('out_for_delivery');
});

it("reads track91's prose for the destination post's delivery and movement", () => {
  expect(classifyIndiaPostEvent('Delivered', 'Delivered')).toEqual({ status: 'delivered', stage: 'delivered' });
  expect(classifyIndiaPostEvent('Dispatched', 'Dispatched')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  expect(classifyIndiaPostEvent('Aircraft arrival in Transit country', 'Aircraft arrival in Transit country'))
    .toEqual({ status: 'in_transit', stage: 'in_transit' });
  // The airline handing the item back to the post is no return to the sender.
  expect(classifyIndiaPostEvent('Returned by Airline', 'Returned by Airline')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  expect(statusMap.stage('Returned by Airline', 'returned by airline')).toBe('in_transit');
  // Matched whole: a failure worded around it reads first, and an arrival at the delivery office is not a delivery.
  expect(classifyIndiaPostEvent('Item Not Delivered', 'Item Not Delivered').stage).toBe('failed_attempt');
  expect(classifyIndiaPostEvent('Arrived at the delivery Post office', 'Arrived at the delivery Post office').stage).toBe('in_transit');
  expect(statusMap.stage('Delivered', 'Delivered')).toBe('delivered');
});

it('reads "lost" only as a whole word, not Lagos before "To" in a flight remark', () => {
  expect(classifyIndiaPostEvent('MailArrived', 'MAIL_ARRIVED', 'Flight No: ZZ0102 (From LOS To CDG)').stage).toBe('in_transit');
  expect(classifyIndiaPostEvent('ItemLost', 'Item Lost').stage).toBe('exception');
  expect(classifyIndiaPostEvent('ITEM_LOST').stage).toBe('exception');
});

describe('India Post tracking input', () => {
  it('accepts only valid India-issued S10 identifiers and builds the scraper URL', () => {
    expect(normalizeIndiaPostTrackingNumber('jn 999.999-987 in')).toBe(SAMPLE_NUMBER);
    const url = new URL(indiaPostTrackingUrl(SAMPLE_NUMBER));
    expect(url.origin).toBe('https://myspeedpost.com');
    expect(url.pathname).toBe('/track');
    expect(url.searchParams.get('n')).toBe(SAMPLE_NUMBER);
    expect(url.searchParams.get('sync')).toBe('true');

    for (const value of [
      'JN067614885IN',
      'JN067614884FR',
      'JN999999987IN&admin=true',
      '123',
    ]) {
      expect(() => normalizeIndiaPostTrackingNumber(value)).toThrow('valid 13-character S10');
    }
  });
});

describe('India Post response normalization', () => {
  it('sorts real-format events, maps stages, and keeps who a delivery remark says took the item', () => {
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(), SAMPLE_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Item Delivered (Received by Jane Example)',
      signed_by: 'Jane Example',
      expected_delivery: null,
      timezone: 'Asia/Kolkata',
    });
    expect(result.events).toHaveLength(3);
    expect(result.events?.[0]).toMatchObject({
      location: 'Maker SO 841215',
      description: 'Item Delivered (Received by Jane Example)',
      stage: 'delivered',
      provider_code: 'ItemDelivered',
    });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(JSON.stringify(result)).not.toContain('recipient_address');
    expect(JSON.stringify(result)).not.toContain('pincode_info');
    expect(JSON.stringify(result)).not.toContain('must never survive normalization');
  });

  it('shows a remark that says more than the event after its wording, and reads its stage with it', () => {
    const row = (event: string, eventType: string, remarks: string) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [{
      tracked_at: '2026-09-01T11:25:04.000000Z', event, event_type: eventType, office: 'Example SO', pincode: '110001', remarks,
    }]), SAMPLE_NUMBER).events?.[0];
    const missed = row('ITEM_RECEIVE', 'ItemReceived', 'Addressee refused the item');
    expect(missed).toMatchObject({ description: 'Item Received (Addressee refused the item)', stage: 'exception' });
    expect(statusMap.stage('ItemReceived', normalizeStatusWording(missed!.description!))).toBe('exception');
    // A remark that repeats the event, as its code or its words, or gives a flight adds nothing.
    for (const remark of ['ITEM_RECEIVE', 'Item Received', 'BAG_RECEIVE', 'NA', '-', 'Flight No: ZZ0102 (From CHZRH To USJFK)']) {
      expect(row('ITEM_RECEIVE', 'ItemReceived', remark)?.description).toBe('Item Received');
    }
  });

  it('reads the rows after the destination office sends the item back as the return, until the sender has it', () => {
    const row = (tracked_at: string, event_type: string, event: string, office: string) =>
      ({ tracked_at, event_type, event, office, pincode: '', remarks: '' });
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-01T02:34:51.000000Z', 'ItemBooked', 'Item Booked', 'Dadar BPC'),
      row('2026-09-03T05:20:00.000000Z', 'OutForDelivery', 'Taken out for delivery', 'Maker SO'),
      row('2026-09-03T05:27:00.000000Z', 'ItemReturned', 'Item Returned to Sender', 'Maker SO'),
      row('2026-09-03T06:00:00.000000Z', 'ItemDispatched', 'Item Dispatched', 'Maker SO'),
      row('2026-09-06T04:00:00.000000Z', 'OutForDelivery', 'Taken out for delivery', 'Dadar BPC'),
    ]), SAMPLE_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(result.events?.map((event) => [event.stage, event.provider_leg])).toEqual([
      ['exception', 'return'], ['exception', 'return'], ['exception', 'return'], ['out_for_delivery', undefined], ['accepted', undefined],
    ]);
    expect(classifyIndiaPostEvent('ItemDelivered', 'Item Delivered (Returned to Sender)')).toEqual({ status: 'exception', stage: 'returned' });
    const office = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-05T04:00:00.000000Z', 'ReturnedToBookingOffice', 'Returned to Booking Office', 'Dadar BPC'),
      row('2026-09-06T04:00:00.000000Z', 'ReturnedToCustomer', 'Returned to Customer', 'Dadar BPC'),
    ]), SAMPLE_NUMBER);
    expect(office.events?.map((event) => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
  });

  it('starts the return at a bare "Item Return" once the item has left that office', () => {
    const row = (tracked_at: string, event_type: string, event: string, office: string) =>
      ({ tracked_at, event_type, event, office, pincode: '', remarks: '' });
    const parse = (...rows: Record<string, unknown>[]) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-01T02:34:51.000000Z', 'ItemBooked', 'Item Booked', 'Dadar BPC'),
      row('2026-09-03T05:20:00.000000Z', 'ItemInvoiced', 'Item Invoice', 'Maker SO'),
      row('2026-09-03T11:20:00.000000Z', 'ItemReturned', 'Item Return', 'Maker SO'), ...rows]), SAMPLE_NUMBER);
    const back = parse(row('2026-09-04T06:00:00.000000Z', 'BagDispatched', 'Bag Dispatched', 'Maker SO'),
      row('2026-09-05T06:00:00.000000Z', 'ItemReceived', 'Item Received', 'Mumbai NSH'),
      row('2026-09-06T04:00:00.000000Z', 'ItemDelivered', 'Item Delivery', 'Dadar BPC'));
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(back.events?.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'exception', 'in_transit', 'accepted']);
    // Brought back to the office and delivered from it the next day, it reached its recipient.
    const again = parse(row('2026-09-04T06:00:00.000000Z', 'ItemDelivered', 'Item Delivery', 'Maker SO'));
    expect(again).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(again.events?.[1]).not.toHaveProperty('provider_leg');
    // Another office alone can be the branch office that takes the next round.
    const branch = parse(row('2026-09-04T06:00:00.000000Z', 'ItemReceived', 'Item Received', 'Example BO'),
      row('2026-09-04T09:00:00.000000Z', 'ItemDelivered', 'Item Delivery', 'Example BO'));
    expect(branch).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(branch.events?.map((event) => event.stage)).toEqual(['delivered', 'in_transit', 'in_transit', 'in_transit', 'accepted']);
  });

  it('takes an office of the booking’s sorting district as the way back after a bare "Item Return"', () => {
    const row = (tracked_at: string, event_type: string, event: string, office: string, pincode: string) =>
      ({ tracked_at, event_type, event, office, pincode, remarks: '' });
    const parse = (office: string, pincode: string) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-01T02:34:51.000000Z', 'ItemBooked', 'Item Booked', 'Dadar BPC', '400014'),
      row('2026-09-03T11:20:00.000000Z', 'ItemReturned', 'Item Return', 'Example SO', '384315'),
      row('2026-09-04T06:00:00.000000Z', 'BagReceived', 'Bag Received', 'Example ICH', '384001'),
      row('2026-09-05T06:00:00.000000Z', 'ItemDelivered', 'Item Delivery', office, pincode)]), SAMPLE_NUMBER);
    expect(parse('Maker SO', '400027')).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(parse('Example BO', '384320')).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('takes an office the item passed on its way as the way back, and starts a return written twice at the row that stands', () => {
    const row = (tracked_at: string, event_type: string, event: string, office: string, pincode: string) =>
      ({ tracked_at, event_type, event, office, pincode, remarks: '' });
    const parse = (...rows: Record<string, unknown>[]) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-01T02:34:51.000000Z', 'ItemBooked', 'Item Booked', 'Dadar BPC', '400014'),
      row('2026-09-02T02:34:51.000000Z', 'BagReceived', 'Bag Received', 'Example NSH', '380004'),
      row('2026-09-03T11:20:00.000000Z', 'ItemReturned', 'Item Return', 'Example SO', '384315'), ...rows]), SAMPLE_NUMBER);
    const delivered = (office: string, pincode: string) => row('2026-09-07T06:00:00.000000Z', 'ItemDelivered', 'Item Delivery', office, pincode);
    // The sender lives outside the district that booked the item: the hub it came through shows the way back.
    expect(parse(row('2026-09-05T06:00:00.000000Z', 'BagReceived', 'Bag Received', 'Example NSH', '380004'), delivered('Sender SO', '382001')))
      .toMatchObject({ status: 'exception', current_stage: 'returned' });
    // A hub it had not passed can be the next round's.
    expect(parse(row('2026-09-05T06:00:00.000000Z', 'BagReceived', 'Bag Received', 'Other NSH', '390001'), delivered('Example BO', '384320')))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // The words "Returned to Sender" after a bare return stand by themselves, whatever office comes next.
    expect(parse(row('2026-09-04T05:27:00.000000Z', 'ItemReturned', 'Item Returned to Sender', 'Example SO', '384315'), delivered('Sender SO', '382001')))
      .toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('gives an item its office takes out again after "Item Returned to Sender" to its recipient', () => {
    const row = (tracked_at: string, event_type: string, event: string) => ({ tracked_at, event_type, event, office: 'Maker SO', pincode: '', remarks: '' });
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-03T05:27:00.000000Z', 'ItemReturned', 'Item Returned to Sender'),
      row('2026-09-04T05:27:00.000000Z', 'OutForDelivery', 'Taken out for delivery'),
      row('2026-09-04T09:27:00.000000Z', 'ItemDelivered', 'Item Delivered'),
    ]), SAMPLE_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'exception']);
  });

  it('names who took the item at its last delivery only, not at one before a new round', () => {
    const row = (tracked_at: string, event_type: string, event: string, remarks = '') =>
      ({ tracked_at, event_type, event, office: 'Maker SO', pincode: '', remarks });
    const read = (...rows: ReturnType<typeof row>[]) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, rows), SAMPLE_NUMBER);
    const first = row('2026-09-03T09:27:00.000000Z', 'ItemDelivered', 'Item Delivered', 'Received by Jane Example');
    const again = row('2026-09-04T09:27:00.000000Z', 'ItemDelivered', 'Item Delivered');
    for (const between of [row('2026-09-04T05:27:00.000000Z', 'OutForDelivery', 'Taken out for delivery'),
      row('2026-09-03T12:27:00.000000Z', 'ItemDispatched', 'Item Dispatched')]) {
      const result = read(first, between, again);
      expect(result.current_stage).toBe('delivered');
      expect(result).not.toHaveProperty('signed_by');
    }
    // A delivery written twice still names them.
    const twice = read(first, again);
    expect(twice).toMatchObject({ current_stage: 'delivered', signed_by: 'Jane Example' });
    expect(viewerText(twice)).not.toContain('Jane Example');
  });

  it('names who the delivery\'s remark says the article was delivered to, and keeps no remark that repeats the delivery', () => {
    const read = (remarks: string) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      { tracked_at: '2026-09-03T09:27:00.000000Z', event_type: 'ItemDelivered', event: 'Item Delivered(Addressee)', office: 'Maker SO', pincode: '', remarks },
    ]), SAMPLE_NUMBER);
    const named = read('Article Delivered to Jane Example');
    expect(named).toMatchObject({ signed_by: 'Jane Example', last_status_text: 'Item Delivered(Addressee) (Article Delivered to Jane Example)' });
    expect(viewerText(named)).not.toContain('Jane Example');
    expect(read('Article Delivered to Addressee')).toMatchObject({ signed_by: 'Recipient' });
    for (const filler of ['Article Delivered to x', 'Article Delivered to xxx']) expect(read(filler)).not.toHaveProperty('signed_by');
    expect(read('Article Delivered to Security Gate')).toMatchObject({ delivery_note: 'Security Gate' });
    expect(read('Delivered')).toMatchObject({ last_status_text: 'Item Delivered(Addressee)' });
    expect(read('Delivered')).not.toHaveProperty('signed_by');
  });

  it('keeps an item delivered when the office that booked it files its bagging afterwards', () => {
    const row = (tracked_at: string, event_type: string, event: string, office: string, pincode: string) =>
      ({ tracked_at, event_type, event, office, pincode, remarks: '' });
    const delivered = row('2026-09-04T06:19:30.000000Z', 'ItemDelivered', 'Item Delivered(Addressee)', 'Maker BO', '680001');
    const read = (...rows: ReturnType<typeof row>[]) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-02T09:38:29.000000Z', 'ItemBooked', 'Item Booked', 'Example HO', '686001'),
      row('2026-09-02T13:38:41.000000Z', 'ItemBagged', 'Item bagged', 'Example PH', '686002'), ...rows,
    ]), SAMPLE_NUMBER);
    const late = read(delivered, row('2026-09-04T12:06:28.000000Z', 'ItemBagged', 'Item bagged', 'Example HO', '686001'));
    expect(late).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Item Delivered(Addressee)', last_update: '2026-09-04T06:19:30Z' });
    expect(late.events?.[0]).toMatchObject({ description: 'Item bagged', stage: 'delivered', stage_source: 'none' });
    // Any other office's bagging, or one before the delivery, moves the item.
    expect(read(delivered, row('2026-09-04T12:06:28.000000Z', 'ItemBagged', 'Item bagged', 'Maker PH', '680002')).current_stage).toBe('in_transit');
    expect(read(row('2026-09-02T12:06:28.000000Z', 'ItemBagged', 'Item bagged', 'Example HO', '686001')).current_stage).toBe('in_transit');
  });

  it('ends an unclaimed item with its sender after rounds that found the door locked', () => {
    const row = (tracked_at: string, event_type: string, event: string, remarks = '') =>
      ({ tracked_at, event_type, event, office: 'Maker SO', pincode: '', remarks });
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      row('2026-09-02T05:20:00.000000Z', 'OutForDelivery', 'Taken out for delivery'),
      row('2026-09-02T08:30:00.000000Z', 'ItemOnHold', 'Item Kept on Hold', 'Door Locked'),
      row('2026-09-04T08:00:00.000000Z', 'ItemReturned', 'Item Returned to Sender', 'Unclaimed'),
      row('2026-09-05T05:00:00.000000Z', 'OutForDelivery', 'Taken out for delivery'),
      row('2026-09-05T09:00:00.000000Z', 'ItemDeliveredToSender', 'Item Delivered(Sender)', 'Delivered'),
    ]), SAMPLE_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events?.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'failed_attempt', 'out_for_delivery']);
    expect(classifyIndiaPostEvent('ItemDelivered', 'Item Delivered(Addressee)')).toEqual({ status: 'delivered', stage: 'delivered' });
  });

  it('keeps an office point only from a verified entry for the same office', () => {
    const events = parseIndiaPostTrackingHtml(trackingHistoryHtml(), SAMPLE_NUMBER).events ?? [];
    const byOffice = Object.fromEntries(events.map((event) => [event.location, event.point]));

    expect(byOffice['Mumbai NSH 400099']).toEqual({ latitude: 19.1136, longitude: 72.8697 });
    // The pincode's directory entry is another office.
    expect(byOffice['Dadar BPC 400014']).toBeUndefined();
    // Unverified entries can be hundreds of kilometres off.
    expect(byOffice['Maker SO 841215']).toBeUndefined();
  });

  it('distinguishes accepted, transit, delivery, failure, and return events', () => {
    expect(classifyIndiaPostEvent('ItemBooked')).toEqual({
      status: 'pending',
      stage: 'accepted',
    });
    expect(classifyIndiaPostEvent('ItemDispatched')).toEqual({
      status: 'in_transit',
      stage: 'in_transit',
    });
    expect(classifyIndiaPostEvent('OutForDelivery')).toEqual({
      status: 'out_for_delivery',
      stage: 'out_for_delivery',
    });
    expect(classifyIndiaPostEvent('DeliveryAttempted')).toEqual({
      status: 'exception',
      stage: 'failed_attempt',
    });
    expect(classifyIndiaPostEvent('ReturnToSender')).toEqual({
      status: 'exception',
      stage: 'exception',
    });
    // Nothing recognized: a scan happened, but the caller can see it was not
    // classified, and the parcel-level status falls back to plain transit.
    expect(classifyIndiaPostEvent('Something completely new')).toEqual({
      status: 'unknown',
      stage: 'in_transit',
    });
    expect(parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [{
      tracked_at: '2026-09-01T11:25:04.000000Z',
      event: 'Something completely new',
      event_type: 'SomethingNew',
      office: 'Maker SO',
      pincode: '841215',
    }]), SAMPLE_NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('rejects a response belonging to another consignment', () => {
    expect(() => parseIndiaPostTrackingHtml(
      trackingHistoryHtml(WRONG_VALID_NUMBER),
      SAMPLE_NUMBER,
    )).toThrow(SchemaError);
    expect(() => parseIndiaPostTrackingHtml(
      trackingHistoryHtml(WRONG_VALID_NUMBER),
      SAMPLE_NUMBER,
    )).toThrow('different shipment');
  });

  it('spells out code-only events and treats customs hand-backs as moving on', () => {
    const result = parseIndiaPostTrackingHtml(
      trackingHistoryHtml(SAMPLE_NUMBER, EXPORT_CUSTOMS.tracking_events, EXPORT_CUSTOMS.synced_at),
      SAMPLE_NUMBER,
    );
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Transferred to Office of Exchange', 'in_transit'],
      ['Item released by export Customs', 'in_transit'],
      ['Item Returned from Customs', 'in_transit'],
      ['Item Presented to Customs', 'customs'],
      ['Bag Forwarded', 'in_transit'],
      ['Bag Dispatched', 'in_transit'],
      // Matches the prose of rows synced earlier, so a stored row is not duplicated.
      ['Item Booked', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', source_synced_at: '2026-06-20T08:00:00Z' });
    expect(classifyIndiaPostEvent('CustomReturn', 'CUSTOM_RETURN')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(classifyIndiaPostEvent('Item returned from export Customs/Security')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  });

  it('reads a take-off on its airport\'s clock, whatever its wording, and leaves office rows alone', () => {
    const result = parseIndiaPostTrackingHtml(
      trackingHistoryHtml(SAMPLE_NUMBER, FLIGHT_LEGS.tracking_events, FLIGHT_LEGS.synced_at),
      SAMPLE_NUMBER,
    );
    expect(result.events?.map((event) => [event.time, event.description, event.location])).toEqual([
      // Labelled 20:05Z and 01:40Z: the wall clocks of Paris and Delhi.
      ['2026-07-11T20:05:00+02:00', 'Aircraft Departure', 'Paris Charles de Gaulle Airport (CDG), France'],
      ['2026-07-11T01:40:00+05:30', 'Aircraft Departure', 'Delhi Airport (DEL), India'],
      // The host hashes the time string into a stored row: these stay as labelled.
      ['2026-07-10T16:45:00Z', 'Transferred to Office of Exchange', 'Example Foreign Post Office 110002'],
      ['2026-07-09T05:40:00Z', 'Item Booked', 'Example GPO 110001'],
    ]);
    expect(result.events?.slice(0, 2).map((event) => [event.stage, event.provider_code])).toEqual([
      ['in_transit', 'AircraftTakeOff'],
      ['in_transit', 'AircraftTakeOff'],
    ]);
    expect(result).toMatchObject({
      status: 'in_transit',
      current_stage: 'in_transit',
      last_status_text: 'Aircraft Departure',
      last_update: '2026-07-11T20:05:00+02:00',
    });
    // As labelled, the newest take-off is later than the sync that reported it.
    const synced = Date.parse(FLIGHT_LEGS.synced_at);
    expect(Date.parse(String(FLIGHT_LEGS.tracking_events.at(-1)?.tracked_at))).toBeGreaterThan(synced);
    expect(Date.parse(String(result.last_update))).toBeLessThan(synced);
  });

  it('follows an airport through its clock change and keeps the label where it knows no zone', () => {
    const times = (events: Array<Record<string, unknown>>) =>
      parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events), SAMPLE_NUMBER).events?.map((event) => event.time);

    expect(times([
      takeOff('2026-03-28T22:10:00.000000Z', 'Office - CDG 00000003'),
      takeOff('2026-03-29T22:10:00.000000Z', 'Office - CDG 00000003'),
    ])).toEqual(['2026-03-29T22:10:00+02:00', '2026-03-28T22:10:00+01:00']);
    // Any airport the gazetteer knows, and a code it does not.
    expect(times([takeOff('2026-07-11T20:05:00.000000Z', 'Office - GRU 00000004')])).toEqual(['2026-07-11T20:05:00-03:00']);
    expect(times([takeOff('2026-07-11T20:05:00.000000Z', 'Office - ZZZ 00000004')])).toEqual(['2026-07-11T20:05:00Z']);
    // A take-off at an office that names no airport, and another code at an airport.
    expect(times([takeOff('2026-07-11T01:40:00.000000Z', 'Office - 00000001')])).toEqual(['2026-07-11T01:40:00Z']);
    expect(times([takeOff('2026-07-11T01:40:00.000000Z', 'Office - DEL 00000002', 'Unknown')])).toEqual(['2026-07-11T01:40:00Z']);
  });

  it("reads a flight's landing on the clock of the airport its route lands at", () => {
    const flight = (trackedAt: string, eventType: string, event: string, route: string) => ({ tracked_at: trackedAt, event, event_type: eventType,
      office: 'Office - ZRH', pincode: '', remarks: `Flight No: ZZ0052 (From ${route})` });
    const times = (events: Array<Record<string, unknown>>) =>
      parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events), SAMPLE_NUMBER).events?.map((event) => [event.time, event.provider_code]);
    // Labelled 21:40Z, under four hours into a transatlantic flight; on Boston's clock it lands 8 h 45 after take-off.
    expect(times([
      flight('2026-02-10T21:40:00.000000Z', 'AircraftArrived', 'Aircraft arrival in Transit country', 'ZRH To BOS'),
      flight('2026-02-10T18:55:00.000000Z', 'AircraftTakeOff', 'AIRCRAFT_DEPARTURE', 'ZRH To BOS'),
    ])).toEqual([['2026-02-10T21:40:00-05:00', 'AircraftArrived'], ['2026-02-10T18:55:00+01:00', 'AircraftTakeOff']]);
    // A landing airport the gazetteer does not know, or a route that does not start at the office, keeps its label.
    expect(times([flight('2026-02-10T21:40:00.000000Z', 'AircraftArrived', 'Aircraft arrival in Transit country', 'ZRH To ZZZ')]))
      .toEqual([['2026-02-10T21:40:00Z', 'AircraftArrived']]);
    expect(times([flight('2026-02-10T21:40:00.000000Z', 'AircraftArrived', 'Aircraft arrival in Transit country', 'ZRH To GRU')]))
      .toEqual([['2026-02-10T21:40:00-03:00', 'AircraftArrived']]);
    expect(times([flight('2026-02-10T21:40:00.000000Z', 'AircraftArrived', 'Aircraft arrival in Transit country', 'FRA To BOS')]))
      .toEqual([['2026-02-10T21:40:00Z', 'AircraftArrived']]);
  });

  it("reads the mail's hand-over to the airport on that airport's clock, before its flight", () => {
    const handOver = (trackedAt: string, office: string) => ({ tracked_at: trackedAt, event: 'Handed over to Airport facility by Airlines',
      event_type: 'HandedOverToAirportFacility', office, pincode: '', remarks: '' });
    const times = (events: Array<Record<string, unknown>>) =>
      parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events), SAMPLE_NUMBER).events?.map((event) => [event.time, event.provider_code]);
    // Labelled 09:57Z at Delhi's office of exchange: as UTC it would follow the 14:05 take-off there.
    expect(times([
      takeOff('2026-11-08T14:05:00.000000Z', 'Office - DEL 00000002'),
      handOver('2026-11-08T09:57:00.000000Z', 'EXAMPLE FOREIGN POST OFFICE'),
    ])).toEqual([['2026-11-08T14:05:00+05:30', 'AircraftTakeOff'], ['2026-11-08T09:57:00+05:30', 'HandedOverToAirportFacility']]);
    // At an airport the office names, its clock; an offset other than UTC stays.
    expect(times([handOver('2026-11-08T09:57:00.000000Z', 'Office - FRA 00000003')])).toEqual([['2026-11-08T09:57:00+01:00', 'HandedOverToAirportFacility']]);
    // An office of exchange abroad, by its UPU code: its airport's clock, as its flight's take-off there.
    expect(times([
      handOver('2026-11-10T20:15:00.000000Z', 'Office - CHZRH'),
      takeOff('2026-11-11T12:40:00.000000Z', 'Office - ZRH'),
    ])).toEqual([['2026-11-11T12:40:00+01:00', 'AircraftTakeOff'], ['2026-11-10T20:15:00+01:00', 'HandedOverToAirportFacility']]);
    expect(times([handOver('2026-11-08T09:57:00.000000Z', 'Office - DEFRAA')])).toEqual([['2026-11-08T09:57:00+01:00', 'HandedOverToAirportFacility']]);
    // India's own office of exchange by its code keeps India's clock; one abroad with no known clock keeps its label.
    expect(times([handOver('2026-11-08T09:57:00.000000Z', 'Office - INMAAB')])).toEqual([['2026-11-08T09:57:00+05:30', 'HandedOverToAirportFacility']]);
    expect(times([handOver('2026-11-08T09:57:00.000000Z', 'Office - USNYCA')])).toEqual([['2026-11-08T09:57:00Z', 'HandedOverToAirportFacility']]);
    // Replies with India Post's own codes give the hand-over as a receipt for a flight leaving the office,
    // and the landing as a completed leg: the same clocks. A receipt with no such flight keeps its label.
    const coded = (trackedAt: string, eventType: string, event: string, office: string, remarks: string) =>
      ({ tracked_at: trackedAt, event, event_type: eventType, office, pincode: '', remarks });
    expect(times([
      coded('2026-11-11T15:40:00.000000Z', 'TransportLegCompleted', 'TRANSPORT_LEG_COMPLETED', 'Office - ZRH', 'Flight No: ZZ0102 (From ZRH To JFK)'),
      coded('2026-11-10T20:15:00.000000Z', 'ItemReceived', 'RECEIVED', 'Office - CHZRH', 'Flight No: ZZ0102 (From CHZRH To USJFK)'),
      coded('2026-11-06T15:23:20.000000Z', 'ItemReceived', 'ITEM_RECEIVE', 'EXAMPLE AIR', ''),
    ])).toEqual([['2026-11-11T15:40:00-05:00', 'TransportLegCompleted'], ['2026-11-10T20:15:00+01:00', 'ItemReceived'],
      ['2026-11-06T15:23:20Z', 'ItemReceived']]);
    expect(times([coded('2026-11-10T20:15:00.000000Z', 'ItemReceived', 'RECEIVED', 'Office - CHZRH', '')]))
      .toEqual([['2026-11-10T20:15:00Z', 'ItemReceived']]);
    expect(times([handOver('2026-11-08T09:57:00+05:30', 'EXAMPLE FOREIGN POST OFFICE')])).toEqual([['2026-11-08T09:57:00+05:30', 'HandedOverToAirportFacility']]);
    // A hand-over that names no office and follows no landing: its clock is unknown, so it keeps its label.
    expect(times([handOver('2026-11-08T09:57:00.000000Z', '')])).toEqual([['2026-11-08T09:57:00Z', 'HandedOverToAirportFacility']]);
  });

  it("reads the destination's hand-over, filed under the first flight's office, on the clock of the airport the last flight landed at", () => {
    const row = (trackedAt: string, eventType: string, office: string, remarks: string) => ({ tracked_at: trackedAt,
      event: eventType, event_type: eventType, office, pincode: '', remarks });
    const times = (events: Array<Record<string, unknown>>) =>
      (parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events), SAMPLE_NUMBER).events ?? []).map((event) => [event.time, event.provider_code]);
    const legs = [
      row('2026-12-15T00:53:00.000000Z', 'AircraftTakeOff', 'Office - BOM', 'Flight No: ZZ0423 (From BOM To SIN)'),
      row('2026-12-17T09:28:00.000000Z', 'AircraftTakeOff', 'Office - SIN', 'Flight No: ZZ7290 (From SIN To AKL)'),
      row('2026-12-18T03:44:00.000000Z', 'AircraftArrived', 'Office - SIN', 'Flight No: ZZ7290 (From SIN To AKL)'),
    ];
    const handOver = (trackedAt: string) =>
      row(trackedAt, 'HandedOverToAirportFacility', 'Office - INBOM', 'Flight No: ZZ0423 (From INBOM To SGSIN)');
    // On India's clock, 08:45 would fall the next morning in Auckland, after its office of exchange took the bag in.
    expect(times([...legs, handOver('2026-12-18T08:45:00.000000Z')]).filter(([, code]) => code === 'HandedOverToAirportFacility'))
      .toEqual([['2026-12-18T08:45:00+13:00', 'HandedOverToAirportFacility']]);
    // Before the landing on that clock, it is the first flight's own hand-over, on India's.
    expect(times([...legs, handOver('2026-12-18T02:10:00.000000Z')]).filter(([, code]) => code === 'HandedOverToAirportFacility'))
      .toEqual([['2026-12-18T02:10:00+05:30', 'HandedOverToAirportFacility']]);
    // A hand-over at an office abroad keeps that office's clock.
    expect(times([...legs, row('2026-12-18T08:45:00.000000Z', 'HandedOverToAirportFacility', 'Office - FRA 00000003', '')])
      .filter(([, code]) => code === 'HandedOverToAirportFacility')).toEqual([['2026-12-18T08:45:00+01:00', 'HandedOverToAirportFacility']]);
  });

  it("reads the destination's hand-over after a direct flight on the clock of the airport that flight landed at", () => {
    const row = (trackedAt: string, eventType: string, office: string, remarks: string) => ({ tracked_at: trackedAt,
      event: eventType, event_type: eventType, office, pincode: '', remarks });
    const times = (events: Array<Record<string, unknown>>) =>
      (parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events), SAMPLE_NUMBER).events ?? []).map((event) => [event.time, event.provider_code]);
    const route = 'Flight No: ZZ0101 (From DEL To JFK)';
    const takenOff = row('2026-11-11T22:40:00.000000Z', 'AircraftTakeOff', 'Office - DEL', route);
    const landed = row('2026-11-12T08:35:00.000000Z', 'AircraftArrived', 'Office - DEL', route);
    const handOver = (trackedAt: string) =>
      row(trackedAt, 'HandedOverToAirportFacility', 'EXAMPLE FOREIGN POST OFFICE', 'Flight No: ZZ0101 (From INDEL To USJFK)');
    // On India's clock, 13:20 would come in mid-flight. The bag's receipt reported with it is on the same clock.
    expect(times([takenOff, landed, handOver('2026-11-12T13:20:00.000000Z'),
      row('2026-11-12T13:20:00.000000Z', 'ItemReceived', 'EXAMPLE FOREIGN POST OFFICE', '')])).toEqual([
      ['2026-11-12T13:20:00-05:00', 'ItemReceived'], ['2026-11-12T13:20:00-05:00', 'HandedOverToAirportFacility'],
      ['2026-11-12T08:35:00-05:00', 'AircraftArrived'], ['2026-11-11T22:40:00+05:30', 'AircraftTakeOff'],
    ]);
    // Neither is at the Indian office they name; a hand-over before the flight is.
    const places = (events: Array<Record<string, unknown>>) =>
      (parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events), SAMPLE_NUMBER).events ?? []).map((event) => event.location);
    expect(places([takenOff, landed, handOver('2026-11-12T13:20:00.000000Z'),
      row('2026-11-12T13:20:00.000000Z', 'ItemReceived', 'EXAMPLE FOREIGN POST OFFICE', '')])).toEqual(['', '', '', 'Delhi Airport (DEL), India']);
    expect(places([takenOff, landed, handOver('2026-11-11T16:05:00.000000Z')])).toEqual(['', 'Delhi Airport (DEL), India', 'EXAMPLE FOREIGN POST OFFICE']);
    // Before the take-off it is India's hand-over, also for the same flight another day; and without the take-off nothing says it flew.
    const clockOf = (events: Array<Record<string, unknown>>) => times(events).find(([, code]) => code === 'HandedOverToAirportFacility')?.[0];
    expect(clockOf([takenOff, landed, handOver('2026-11-11T16:05:00.000000Z')])).toBe('2026-11-11T16:05:00+05:30');
    expect(clockOf([takenOff, landed, handOver('2026-11-12T13:20:00.000000Z'), { ...takenOff, tracked_at: '2026-11-12T22:45:00.000000Z' }]))
      .toBe('2026-11-12T13:20:00+05:30');
    expect(clockOf([landed, handOver('2026-11-12T13:20:00.000000Z')])).toBe('2026-11-12T13:20:00+05:30');
  });

  it('leaves out an event India Post does not name, unless its remark says more', () => {
    const row = (event: string, remarks: string, minute: string) => ({ tracked_at: `2026-11-03T06:${minute}:00.000000Z`, event, event_type: 'Unknown',
      office: 'EXAMPLE EXCHANGE OFFICE', pincode: '', remarks });
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      { tracked_at: '2026-11-02T05:40:00.000000Z', event: 'Item Booked', event_type: 'ItemBooked', office: 'Example GPO', pincode: '110001', remarks: '' },
      row('Unknown Event', '', '10'), row('UNKNOWN_EVENT', 'UNKNOWN_EVENT', '20'), row('Unknown Event', 'Item in customs', '30'), row('Example wording', '', '05'),
    ]), SAMPLE_NUMBER);
    expect(result.events?.map((event) => event.description)).toEqual(['Unknown Event (Item in customs)', 'Example wording', 'Item Booked']);
  });

  it('keeps flight numbers and routes while ignoring unrelated or mismatched remarks', () => {
    const event = takeOff('2026-07-11T20:05:00Z', 'Office - FRA 00000003');
    const parse = (remarks: string, wording = 'UPLIFT') => parseIndiaPostTrackingHtml(
      trackingHistoryHtml(SAMPLE_NUMBER, [{ ...event, event: wording, remarks }]), SAMPLE_NUMBER,
    ).events?.[0];
    const flight = parse('Flight No: ZZ0101 (From FRA To CDG)');
    expect(flight).toMatchObject({
      description: 'Flight ZZ0101 departed: Frankfurt Airport (FRA) → Paris Charles de Gaulle Airport (CDG)',
      location: 'Frankfurt Airport (FRA), Germany',
      stage: 'in_transit',
    });
    expect(locatePlace(flight?.location)).toMatchObject({ country: 'DE', name: 'Frankfurt' });
    expect(parse('Flight No: ZZ0101 (From FRA To CDG)', 'Aircraft Departure')).toEqual(flight);
    for (const remarks of [
      'unrelated details',
      'Flight No: ZZ0101 (From FRA To CDG) unrelated details',
      'Flight No: ZZ0101 (From DEL To CDG)',
    ]) expect(parse(remarks)?.description).toBe('Aircraft Departure');
    expect(classifyIndiaPostEvent('AircraftTakeOff', 'UPLIFT')).toEqual({ status: 'in_transit', stage: 'in_transit' });
  });

  it('re-reads only a take-off labelled UTC', () => {
    const times = (trackedAt: string, office: string) =>
      parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [takeOff(trackedAt, office)]), SAMPLE_NUMBER)
        .events?.map((event) => event.time);

    expect(times('2026-07-11T20:05:00+00:00', 'Office - CDG 00000003')).toEqual(['2026-07-11T20:05:00+02:00']);
    // Another offset is kept, and a value without one is on India's clock, as for any row.
    expect(times('2026-07-11T07:10:00+05:30', 'Office - DEL 00000002')).toEqual(['2026-07-11T07:10:00+05:30']);
    expect(times('2026-07-11T20:05:00+02:00', 'Office - CDG 00000003')).toEqual(['2026-07-11T20:05:00+02:00']);
    expect(times('2026-07-11T20:05:00', 'Office - CDG 00000003')).toEqual(['2026-07-11T20:05:00+05:30']);
  });

  it('locates mail arrival at the flight destination even when the office still names the origin', () => {
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      { ...takeOff('2026-07-11T18:00:00Z', 'Office - FRA'), remarks: 'Flight No: ZZ0101 (From FRA To CDG)' },
      {
        tracked_at: '2026-07-12T10:15:00Z', event: 'MAIL_ARRIVED', event_type: 'MailArrived',
        office: 'Office - FRA', pincode: '110002', remarks: 'Flight No: ZZ0102 (From FRA To CDG)',
        pincode_info: { is_verified: true, office_name: 'Office - FRA', latitude: 28.6, longitude: 77.2 },
      },
    ]), SAMPLE_NUMBER);
    const arrival = result.events?.[0];
    expect(arrival).toEqual({
      time: '2026-07-12T10:15:00+02:00',
      description: 'Flight ZZ0102 arrived: Frankfurt Airport (FRA) → Paris Charles de Gaulle Airport (CDG)',
      location: 'Paris Charles de Gaulle Airport (CDG), France',
      stage: 'in_transit', provider_code: 'MailArrived',
    });
    expect(locatePlace(arrival?.location)).toMatchObject({ name: 'Paris', country: 'FR' });
    expect(result).toMatchObject({ last_status_text: arrival?.description, last_update: arrival?.time });
    expect(result.events?.[1]?.location).toBe('Frankfurt Airport (FRA), Germany');
  });

  it('requires a matching flight remark before moving a mail arrival away from its office', () => {
    const parse = (remarks: string, eventType = 'MailArrived', office = 'Office - FRA') =>
      parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [{
        tracked_at: '2026-07-12T10:15:00Z', event: 'MAIL_ARRIVED', event_type: eventType, office, remarks,
      }]), SAMPLE_NUMBER).events?.[0];
    for (const remarks of [
      '', 'Flight No: ZZ0102 (From FRA To CDG) unrelated details', 'Flight No: ZZ0102 (From DEL To CDG)',
    ]) {
      // An office India Post does not name abroad has no location.
      expect(parse(remarks)).toMatchObject({ description: 'Mail Arrived', location: '' });
    }
    expect(parse('Flight No: ZZ0102 (From FRA To CDG)', 'ItemReceived'))
      .toMatchObject({ description: 'Mail Arrived', location: '' });
    expect(parse('', 'MailArrived', 'Example Sorting Centre'))
      .toMatchObject({ description: 'Mail Arrived', location: 'Example Sorting Centre' });
    expect(parse('Flight No: ZZ0102 (From FRA To GRU)'))
      .toMatchObject({ description: 'Flight ZZ0102 arrived: Frankfurt Airport (FRA) → GRU', location: 'GRU Airport' });
  });

  it('leaves out an office India Post does not name and the foreign-mail PIN', () => {
    const location = (office: string, pincode: string) => parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [{
      tracked_at: '2026-07-12T10:15:00Z', event: 'Item Received', event_type: 'ItemReceived', office, pincode, remarks: '',
    }]), SAMPLE_NUMBER).events?.[0]?.location;
    expect(location('Example GPO', '110001')).toBe('Example GPO 110001');
    expect(location('Example GPO', '999001')).toBe('Example GPO');
    // The PIN still places a scan at an office India Post does not name, unless the office is abroad.
    expect(location('Office - 00000001', '110001')).toBe('110001');
    expect(location('Office - DEL 00000002', '110037')).toBe('110037');
    for (const office of ['Office - FRA', 'Office - DEFRA', 'Office - CDG 00000003']) expect(location(office, '400099'), office).toBe('');
    expect(location('Office - 00000001', '999001')).toBe('');
    // An office of exchange's UPU code opens with its country; an office named abroad keeps its name.
    expect(location('Office - DEFRAA', '400099')).toBe('');
    expect(location('Office - USJFKA', '400099')).toBe('');
    // A code can name a city whose airports each have their own code, as Moscow's and Tokyo's do.
    for (const office of ['Office - RUMOWA', 'Office - JPTYOA', 'Office - CNBJSA', 'Office - KRSELA', 'RUMOWA']) expect(location(office, '400099'), office).toBe('');
    expect(location('Office - INBOMB', '400099')).toBe('400099');
    expect(location('Office - Example Mail Centre', '')).toBe('Example Mail Centre');
    // An office named in one word of five or six letters is no code: no airport of a country it opens with follows.
    expect(location('Office - KANPUR', '208001')).toBe('KANPUR 208001');
    expect(location('Office - INDORE', '452001')).toBe('INDORE 452001');
    expect(location('Office - PATNA', '800001')).toBe('PATNA 800001');
    expect(location('Office - RODGAU', '')).toBe('RODGAU');
    // The code can come without "Office - ".
    expect(location('INMAAB', '600099')).toBe('600099');
    expect(location('DEFRAA', '400099')).toBe('');
    expect(location('KANPUR', '208001')).toBe('KANPUR 208001');
  });

  it('keeps rows newest first once a take-off is back on its own clock', () => {
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      // 18:05 UTC on Paris's clock: before the 19:30 UTC scan it would outrank as labelled.
      takeOff('2026-07-11T20:05:00.000000Z', 'Office - CDG 00000003'),
      { tracked_at: '2026-07-11T19:30:00.000000Z', event: 'Item Received', event_type: 'ItemReceived', office: 'Example Office of Exchange', pincode: '', remarks: '' },
    ]), SAMPLE_NUMBER);

    expect(result.events?.map((event) => event.time)).toEqual(['2026-07-11T19:30:00Z', '2026-07-11T20:05:00+02:00']);
    expect(result).toMatchObject({ last_status_text: 'Item Received', last_update: '2026-07-11T19:30:00Z' });
  });

  it('produces every capability carrier.json declares', () => {
    expect(CAPABILITIES).toEqual(['history', 'location', 'provider_code', 'service_name', 'receiver_address', 'delivery_note']);
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml() + bookingCard('Consignment Details', {
      'Consignment #': SAMPLE_NUMBER, 'Article Type': 'Inland Speed Post', Tariff: '55.00 INR',
    }), SAMPLE_NUMBER);
    expect(result.service_name).toBe('Inland Speed Post');
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.events?.some((event) => event.provider_code)).toBe(true);
    const guarded = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, [
      { tracked_at: '2026-09-03T09:27:00.000000Z', event_type: 'ItemDelivered', event: 'Item Delivered(Addressee)', office: 'Maker SO', pincode: '', remarks: 'Article Delivered to Security Gate' },
    ]), SAMPLE_NUMBER);
    expect(guarded.delivery_note).toBe('Security Gate');
    expect(viewerText(guarded)).not.toContain('Security Gate');
  });
});

describe('India Post scans abroad', () => {
  // MySpeedPost syncs a reply after its newest row.
  const syncAfter = (events: ReadonlyArray<Record<string, unknown>>) =>
    [INBOUND.synced_at, ...events.map((event) => String(event.tracked_at))].sort().at(-1);
  const parse = (destination?: string, events = INBOUND.tracking_events) => parseIndiaPostTrackingHtml(
    trackingHistoryHtml(SAMPLE_NUMBER, events, syncAfter(events)) + (destination ? bookingCards(destination) : ''),
    SAMPLE_NUMBER,
  );
  const clocks = (destination?: string, events = INBOUND.tracking_events) =>
    parse(destination, events).events?.map((event) => event.time ?? `local ${String(event.local_time)}`);

  it('reads the destination post\'s scans on its clock and names the country', () => {
    const result = parse('France');
    expect(result.events?.map((event) => [event.time, event.description, event.location])).toEqual([
      // Labelled 09:10Z, 02:20Z and 12:05Z: India's 14:40, 07:50 and 17:35, the clocks of France.
      // The foreign-mail PIN places no office, and an office India Post does not name has no location.
      ['2026-07-14T14:40:00+02:00', 'Send item to domestic location (Inb)', 'EXAMPLE EXCHANGE OFFICE'],
      ['2026-07-14T07:50:00+02:00', 'Item received at office of exchange (Inb)', 'EXAMPLE EXCHANGE OFFICE'],
      ['2026-07-13T17:35:00+02:00', 'Send item to domestic location (Inb)', ''],
      // India's own rows, and the bag's, keep their labels.
      ['2026-07-12T18:40:00Z', 'Bag unloaded at destination Airport', ''],
      ['2026-07-10T08:15:00Z', 'Transfer to OOE (Otb)', 'EXAMPLE FOREIGN POST OFFICE'],
      ['2026-07-08T05:40:00Z', 'Item Booked', 'Example GPO 110001'],
    ]);
    expect(result).toMatchObject({
      destination_country: 'FR', last_update: '2026-07-14T14:40:00+02:00', timezone: 'Asia/Kolkata',
    });
    expect(result).not.toHaveProperty('last_update_local');
  });

  it("reads the bag's rows the airline reports with Delhi's hand-over on India's clock, though the flight is the destination's", () => {
    const row = (trackedAt: string, eventType: string, event: string, office: string, remarks = '') =>
      ({ tracked_at: trackedAt, event, event_type: eventType, office, pincode: '', remarks });
    const events = [
      row('2026-11-07T15:40:00.000000Z', 'BagUnloaded', 'Bag unloaded at destination Airport', 'Office - DEL', 'Flight No: AI0101 (From DEL To ICN)'),
      row('2026-11-07T15:40:00.000000Z', 'ItemReceived', 'RECEIVED', 'EXAMPLE FOREIGN POST OFFICE'),
      row('2026-11-07T15:41:00.000000Z', 'HandedOverToAirportFacility', 'Handed over to Airport facility by Airlines', 'EXAMPLE FOREIGN POST OFFICE',
        'Flight No: AI0101 (From INDEL To KRICN)'),
      row('2026-11-11T03:30:00.000000Z', 'ItemReceived', 'Item received at office of exchange (Inb)', 'EXAMPLE EXCHANGE OFFICE'),
    ];
    const times = (rows: typeof events, destination: string | undefined = 'South Korea') =>
      Object.fromEntries((parse(destination, rows).events ?? []).map((event) => [event.description, event.time]));
    // Labelled a minute apart: the hand-over at Delhi's office of exchange before the flight, with the bag's rows.
    expect(times(events)).toEqual({
      'Bag unloaded at destination Airport': '2026-11-07T15:40:00+05:30',
      RECEIVED: '2026-11-07T15:40:00+05:30',
      'Handed over to Airport facility by Airlines': '2026-11-07T15:41:00+05:30',
      'Item received at office of exchange (Inb)': '2026-11-11T09:00:00+09:00',
    });
    // Without the destination, the rows are India's alike. A receipt at another office, or rows two minutes away, are not the airline's report.
    expect(times(events, undefined)).toMatchObject({ RECEIVED: '2026-11-07T15:40:00+05:30', 'Handed over to Airport facility by Airlines': '2026-11-07T15:41:00+05:30' });
    expect(times([{ ...events[1]!, office: 'ANOTHER POST OFFICE' }, events[2]!], undefined)).toMatchObject({ RECEIVED: '2026-11-07T15:40:00Z' });
    expect(times([events[0]!, { ...events[2]!, tracked_at: '2026-11-07T15:42:00.000000Z' }], undefined))
      .toMatchObject({ 'Bag unloaded at destination Airport': '2026-11-07T15:40:00Z' });
  });

  it("keeps the wall clock of a row labelled UTC past MySpeedPost's own sync, which no UTC instant can be", () => {
    const row = (trackedAt: string, eventType: string, event: string, office: string, remarks = '') =>
      ({ tracked_at: trackedAt, event, event_type: eventType, office, pincode: '', remarks });
    const events = [
      row('2026-07-20T12:23:00.000000Z', 'BagUnloaded', 'Bag unloaded at destination Airport', 'Office - SGSIN', 'Flight No: ZZ0201 (From SGSIN To AUSYD)'),
      row('2026-07-20T03:53:00.000000Z', 'BagUnloaded', 'Bag unloaded at destination Airport', 'Office - SGSIN', 'Flight No: ZZ0201 (From SGSIN To AUSYD)'),
      row('2026-07-18T09:06:38.000000Z', 'ItemDispatched', 'Dispatched ', 'EXAMPLE FOREIGN POST OFFICE'),
    ];
    const result = parseIndiaPostTrackingHtml(trackingHistoryHtml(SAMPLE_NUMBER, events, '2026-07-20T03:50:05.000000Z'), SAMPLE_NUMBER);
    expect(result.events?.map((event) => [event.time ?? `local ${String(event.local_time)}`, event.provider_code])).toEqual([
      // Labelled eight and a half hours past the sync: an airport's clock ahead of UTC, which the row does not name.
      ['local 2026-07-20T12:23:00', 'BagUnloaded'],
      // A few minutes past it is the label's own minute.
      ['2026-07-20T03:53:00Z', 'BagUnloaded'],
      ['2026-07-18T09:06:38Z', 'ItemDispatched'],
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-07-20T12:23:00', source_synced_at: '2026-07-20T03:50:05Z' });
  });

  it("reads the mail's loading on its flight's airport clock and a bag's unloading where its route ends on that airport's", () => {
    const row = (trackedAt: string, eventType: string, event: string, office: string, remarks = '') =>
      ({ tracked_at: trackedAt, event, event_type: eventType, office, pincode: '', remarks });
    const unloading = (trackedAt: string, route = 'From SGSIN To AUSYD') =>
      row(trackedAt, 'BagUnloaded', 'Bag unloaded at destination Airport', 'Office - SGSIN', `Flight No: ZZ0201 (${route})`);
    const events = [
      unloading('2026-07-20T12:23:00.000000Z'),
      row('2026-07-18T21:06:00.000000Z', 'AircraftArrived', 'Aircraft arrival in Transit country', 'Office - SIN', 'Flight No: ZZ0211 (From SIN To SYD)'),
      row('2026-07-18T10:33:00.000000Z', 'AircraftTakeOff', 'Aircraft Departure', 'Office - SIN', 'Flight No: ZZ0211 (From SIN To SYD)'),
      row('2026-07-17T19:24:00.000000Z', 'Loaded', 'Loaded', 'Office - SIN', 'Flight No: ZZ0211 (From SIN To SYD)'),
      unloading('2026-07-17T11:21:00.000000Z'),
      row('2026-07-17T00:49:00.000000Z', 'AircraftTakeOff', 'Aircraft Departure', 'Office - BOM', 'Flight No: ZZ0423 (From BOM To SIN)'),
      row('2026-07-16T20:32:00.000000Z', 'Loaded', 'Loaded', 'Office - BOM', 'Flight No: ZZ0423 (From BOM To SIN)'),
    ];
    const times = (rows: typeof events) => parse('Australia', rows).events?.map((event) => [event.time, event.provider_code]);
    expect(times(events)).toEqual([
      // Labelled 12:23Z, after the flight to the route's end landed: that airport's wall clock, though the row names the route's first office.
      ['2026-07-20T12:23:00+10:00', 'BagUnloaded'],
      ['2026-07-18T21:06:00+10:00', 'AircraftArrived'],
      ['2026-07-18T10:33:00+08:00', 'AircraftTakeOff'],
      ['2026-07-17T19:24:00+08:00', 'Loaded'],
      // The same row before any flight has left for the route's end, the unloading at its first airport: as labelled.
      ['2026-07-17T11:21:00Z', 'BagUnloaded'],
      ['2026-07-17T00:49:00+05:30', 'AircraftTakeOff'],
      // Labelled 20:32Z, after the 00:49 take-off there were it UTC.
      ['2026-07-16T20:32:00+05:30', 'Loaded'],
    ]);
    // An unloading that would fall before the take-off on the airport's clock, or whose route ends at an airport
    // the gazetteer does not know or no flight left for, keeps its label.
    const flights = events.slice(1, 4);
    const unloaded = (rows: typeof events) => times(rows)?.find(([, code]) => code === 'BagUnloaded')?.[0];
    expect(unloaded([unloading('2026-07-18T11:00:00.000000Z'), ...flights])).toBe('2026-07-18T11:00:00Z');
    expect(unloaded([unloading('2026-07-20T12:23:00.000000Z', 'From SGSIN To AUZZZ'), ...flights])).toBe('2026-07-20T12:23:00Z');
    expect(unloaded([unloading('2026-07-20T12:23:00.000000Z', 'From SGSIN To NZAKL'), ...flights])).toBe('2026-07-20T12:23:00Z');
    // Live shape: a reply in bare codes gives the arrival at the same digits, and one before the flight keeps its label too.
    const arrived = (trackedAt: string) => ({ ...unloading(trackedAt), event_type: 'MailArrived', event: 'MAIL_ARRIVED' });
    expect(times([arrived('2026-07-20T12:23:00.000000Z'), ...flights])?.[0]).toEqual(['2026-07-20T12:23:00+10:00', 'MailArrived']);
    expect(times([...flights, arrived('2026-07-17T11:21:00.000000Z')])?.at(-1)).toEqual(['2026-07-17T11:21:00Z', 'MailArrived']);
    // A loading with no flight leaving its office, or at an airport the gazetteer does not know, keeps its label.
    expect(times([row('2026-07-16T20:32:00.000000Z', 'Loaded', 'Loaded', 'Office - BOM')])).toEqual([['2026-07-16T20:32:00Z', 'Loaded']]);
    expect(times([row('2026-07-16T20:32:00.000000Z', 'Loaded', 'Loaded', 'Office - BOM', 'Flight No: ZZ0423 (From DEL To SIN)')]))
      .toEqual([['2026-07-16T20:32:00Z', 'Loaded']]);
    expect(times([row('2026-07-16T20:32:00.000000Z', 'Loaded', 'Loaded', 'Office - ZZZ', 'Flight No: ZZ0423 (From ZZZ To SIN)')]))
      .toEqual([['2026-07-16T20:32:00Z', 'Loaded']]);
  });

  it('proposes the destination\'s post for the same S10 number', () => {
    expect(deliveryHandoff('india-post', SAMPLE_NUMBER, parse('France')))
      .toEqual({ carrier: 'la-poste', number: SAMPLE_NUMBER, basis: 'destination' });
    expect(deliveryHandoff('india-post', SAMPLE_NUMBER, parse())).toBeNull();
  });

  it('gives the district and state at home, and abroad the town without its country', () => {
    const address = (fields: Record<string, string>) => parseIndiaPostTrackingHtml(
      trackingHistoryHtml(SAMPLE_NUMBER, INBOUND.tracking_events, INBOUND.synced_at) + bookingCard('Origin', { 'City / District': 'ORIGIN CITY', State: 'ORIGIN STATE', Country: 'INDIA' })
        + bookingCard('Destination', fields), SAMPLE_NUMBER).receiver_address;
    // The office at home is the post office that delivers, not the recipient's place.
    expect(address({ 'Destination Office': 'Example Bazar SO', 'City / District': 'EXAMPLE DISTRICT', State: 'EXAMPLE STATE', Country: 'INDIA' }))
      .toBe('EXAMPLE DISTRICT, EXAMPLE STATE');
    expect(address({ 'Destination Office': 'Example Bazar SO', Country: 'INDIA' })).toBeUndefined();
    expect(address({ 'Destination Office': '00001 Villa Esempio EX, Italy', Country: 'Italy' })).toBe('00001 Villa Esempio EX');
    expect(address({ 'Destination Office': 'Exampleville, CANADA', Country: 'CANADA' })).toBe('Exampleville');
    expect(address({ 'Destination Office': 'Canada', Country: 'CANADA' })).toBeUndefined();
    expect(address({ Country: 'United States' })).toBeUndefined();
  });

  it('keeps India\'s labels without a foreign destination', () => {
    const labelled = ['2026-07-14T09:10:00Z', '2026-07-14T02:20:00Z', '2026-07-13T12:05:00Z',
      '2026-07-12T18:40:00Z', '2026-07-10T08:15:00Z', '2026-07-08T05:40:00Z'];
    expect(clocks()).toEqual(labelled);
    expect(clocks('INDIA')).toEqual(labelled);
    expect(parse('INDIA')).toMatchObject({ destination_country: 'IN' });
    // Not a country name: no destination at all.
    for (const garbage of ['12345', 'France <b>75001</b>', 'x'.repeat(81)]) {
      expect(clocks(garbage)).toEqual(labelled);
      expect(parse(garbage)).not.toHaveProperty('destination_country');
      expect(parse(garbage)).not.toHaveProperty('destination_country_name');
    }
  });

  it('keeps a wall clock without an offset where the destination has no single zone', () => {
    for (const [destination, field] of [['United States', { destination_country: 'US' }], ['Atlantis', { destination_country_name: 'Atlantis' }]] as const) {
      expect(clocks(destination)?.slice(0, 4)).toEqual([
        'local 2026-07-14T14:40:00', 'local 2026-07-14T07:50:00', 'local 2026-07-13T17:35:00', '2026-07-12T18:40:00Z',
      ]);
      expect(parse(destination)).toMatchObject({ ...field, last_update: null, last_update_local: '2026-07-14T14:40:00' });
    }
  });

  it('picks the same rows in a reply worded in bare codes', () => {
    const result = parse('France', INBOUND_CODES.tracking_events);
    expect(result.events?.map((event) => [event.time, event.provider_code, event.location])).toEqual([
      ['2026-07-14T14:40:00+02:00', 'ItemDispatched', 'EXAMPLE EXCHANGE OFFICE'],
      ['2026-07-14T07:50:00+02:00', 'ItemReceived', 'EXAMPLE EXCHANGE OFFICE'],
      ['2026-07-13T17:35:00+02:00', 'ItemDispatched', ''],
      // The arrival in France places the rows after it; it keeps its label.
      ['2026-07-12T18:40:00Z', 'MailArrived', 'Paris Charles de Gaulle Airport (CDG), France'],
      ['2026-07-10T08:15:00Z', 'ItemTransfered', 'EXAMPLE FOREIGN POST OFFICE'],
      ['2026-07-08T05:40:00Z', 'ItemBooked', 'Example GPO 110001'],
    ]);
    // An arrival in another country does not; with neither, the labels stay.
    const elsewhere = INBOUND_CODES.tracking_events.map((row) => (
      row.event_type === 'MailArrived' ? { ...row, remarks: 'Flight No: ZZ0102 (From FRA To LHR)' } : row));
    expect(clocks('France', elsewhere)?.slice(0, 3))
      .toEqual(['2026-07-14T09:10:00Z', '2026-07-14T02:20:00Z', '2026-07-13T12:05:00Z']);
  });

  it("gives a scan abroad one code in prose, in bare codes and from track91, so that it takes over the row stored under India's label", () => {
    // Prose with the destination, then bare codes with no arrival to place them, on India's clock.
    const unplaced = INBOUND_CODES.tracking_events.filter((row) => row.event_type !== 'MailArrived');
    const rows = (events: Array<Record<string, unknown>>, destination?: string) => parse(destination, events).events!.filter((event) => event.time! > '2026-07-13');
    const digits = (time: string) => new Date(time).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).replace(' ', 'T');
    const [placed, labelled] = [rows(INBOUND.tracking_events, 'France'), rows(unplaced)];
    expect(placed.map((event) => event.time)).not.toEqual(labelled.map((event) => event.time));
    // The app's policy compares these three, and here no two scans of a reply share them.
    const scans = placed.map((event) => [event.time!.slice(0, 19), event.provider_code, event.location]);
    expect(labelled.map((event) => [digits(event.time!), event.provider_code, event.location])).toEqual(scans);
    expect(scans.map(([, code]) => code)).toEqual(['ItemDispatched', 'ItemReceived', 'ItemDispatched']);
    expect(new Set(scans.map((scan) => scan.join())).size).toBe(3);
    const track91Codes = (...wordings: string[]) => parseIndiaPostTrack91Result({
      provider_code: 'india-post', tracking_number: SAMPLE_NUMBER, tracked_at: '2026-07-15T06:00:00Z',
      events: wordings.map((event, index) => ({ event_code: 'in_transit', event, tracked_at: `2026-07-14T0${9 - index}:10:00Z`, location: { address: 'EXAMPLE EXCHANGE OFFICE' }, remarks: null })),
    }, SAMPLE_NUMBER).events!.map((event) => event.provider_code);
    const codes = ['ItemDispatched', 'ItemOnHold', 'ItemReceived'];
    expect(track91Codes('ITEM_DISPATCH', 'ITEM_HOLD', 'ITEM_RECEIVE')).toEqual(codes);
    expect(track91Codes('Send item to domestic location (Inb)', 'Item held at office of exchange (Inb)', 'Item received at office of exchange (Inb)')).toEqual(codes);
  });

  it('keeps India\'s clock on a way back', () => {
    const transfer = { tracked_at: '2026-07-20T06:00:00.000000Z', event_type: 'ItemTransfered', office: 'EXAMPLE EXCHANGE OFFICE', pincode: '' };
    const received = { tracked_at: '2026-07-25T04:30:00.000000Z', event_type: 'ItemReceived', office: 'EXAMPLE FOREIGN POST OFFICE', pincode: '' };
    const returned = (events: Array<Record<string, unknown>>, ...after: Array<Record<string, unknown>>) =>
      clocks('France', [...events, ...after])?.slice(0, after.length + 1);
    expect(returned(INBOUND.tracking_events,
      { ...transfer, event: 'Transfer to OOE (Otb)', remarks: 'Transfer to OOE (Otb)' },
      { ...received, event: 'Item received at office of exchange (Inb)', remarks: 'Item received at office of exchange (Inb)' },
    )).toEqual(['2026-07-25T04:30:00Z', '2026-07-20T06:00:00Z', '2026-07-14T14:40:00+02:00']);
    expect(returned(INBOUND_CODES.tracking_events,
      { ...transfer, event: 'TRANSFER_OOE', remarks: '' }, { ...received, event: 'ITEM_RECEIVE', remarks: '' },
    )).toEqual(['2026-07-25T04:30:00Z', '2026-07-20T06:00:00Z', '2026-07-14T14:40:00+02:00']);
    // Landing in India again.
    expect(returned(INBOUND_CODES.tracking_events,
      { tracked_at: '2026-07-22T10:00:00.000000Z', event: 'MAIL_ARRIVED', event_type: 'MailArrived', office: 'Office - CDG', pincode: '', remarks: 'Flight No: ZZ0201 (From CDG To DEL)' },
      { ...received, event: 'ITEM_RECEIVE', remarks: '' },
    )).toEqual(['2026-07-25T04:30:00Z', '2026-07-22T10:00:00Z', '2026-07-14T14:40:00+02:00']);
  });

  describe('without a Destination card', () => {
    const row = (trackedAt: string, eventType: string, event: string, office: string, remarks = '', pincode = '999001') =>
      ({ tracked_at: trackedAt, event, event_type: eventType, office, pincode, remarks });
    // By way of Abu Dhabi to London, in bare codes. No arrival is relayed.
    const flown = [
      row('2026-11-02T05:40:00.000000Z', 'ItemBooked', 'ITEM_BOOK', 'Example GPO', '', '110001'),
      row('2026-11-04T06:00:00.000000Z', 'ItemTransfered', 'TRANSFER_OOE', 'EXAMPLE FOREIGN POST OFFICE'),
      // Delhi's 03:10 and Abu Dhabi's 09:20, labelled UTC.
      row('2026-11-05T03:10:00.000000Z', 'AircraftTakeOff', 'UPLIFT', 'Office - DEL', 'Flight No: ZZ0201 (From DEL To AUH)', ''),
      row('2026-11-05T09:20:00.000000Z', 'AircraftTakeOff', 'UPLIFT', 'Office - AUH', 'Flight No: ZZ0202 (From AUH To LHR)', ''),
      // The office of exchange's 16:30 and 21:45, labelled as India's.
      row('2026-11-05T11:00:00.000000Z', 'ItemReceived', 'ITEM_RECEIVE', 'EXAMPLE EXCHANGE OFFICE'),
      row('2026-11-05T16:15:00.000000Z', 'ItemDispatched', 'ITEM_DISPATCH', 'EXAMPLE EXCHANGE OFFICE', 'ITEM_DISPATCH'),
    ];
    const read = [
      'local 2026-11-05T21:45:00', 'local 2026-11-05T16:30:00',
      '2026-11-05T09:20:00+04:00', '2026-11-05T03:10:00+05:30', '2026-11-04T06:00:00Z', '2026-11-02T05:40:00Z',
    ];
    // The same rows as track91 relays them.
    const track91Clocks = (rows: Array<Record<string, unknown>>) => parseIndiaPostTrack91Result({
      provider_code: 'india-post', tracking_number: SAMPLE_NUMBER, tracked_at: '2026-11-11T00:00:00Z',
      events: rows.map((item) => ({ event_code: 'in_transit', event: item.event, tracked_at: item.tracked_at,
        location: { address: item.office }, remarks: item.remarks })),
    }, SAMPLE_NUMBER).events?.map((event) => event.time ?? `local ${String(event.local_time)}`);

    it("reads the scans after the last flight from India on their wall clock, as a prose reply's", () => {
      expect(clocks(undefined, flown)).toEqual(read);
      expect(track91Clocks(flown)).toEqual(read);
      const prose = flown.map((item) => (
        item.event === 'ITEM_RECEIVE' ? { ...item, event: 'Item received at office of exchange (Inb)', remarks: 'Item received at office of exchange (Inb)' }
          : item.event === 'ITEM_DISPATCH' ? { ...item, event: 'Send item to domestic location (Inb)', event_type: 'SendItemToDomestic', remarks: 'Send item to domestic location (Inb)' }
            : item));
      expect(clocks(undefined, prose)).toEqual(read);
      expect(track91Clocks(prose)).toEqual(read);
      // The flights do not name the destination to the host.
      expect(parse(undefined, flown)).toMatchObject({ last_update: null, last_update_local: '2026-11-05T21:45:00' });
      expect(parse(undefined, flown)).not.toHaveProperty('destination_country');
    });

    it("starts at the final leg's take-off, or at an arrival in its country", () => {
      // India's scan after the flight to the hub left Delhi, before the final leg's, keeps its label.
      const late = row('2026-11-05T04:30:00.000000Z', 'BagDispatched', 'BAG_DISPATCH', 'EXAMPLE FOREIGN POST OFFICE');
      const withLate = [...read.slice(0, 3), '2026-11-05T04:30:00Z', ...read.slice(3)];
      expect(clocks(undefined, [...flown, late])).toEqual(withLate);
      expect(track91Clocks([...flown, late])).toEqual(withLate);
      // An arrival at the hub, before the final leg's take-off, does not place the rows after that there.
      const hub = row('2026-11-05T01:10:00.000000Z', 'MailArrived', 'MAIL_ARRIVED', 'Office - INDEL', 'Flight No: ZZ0201 (From INDEL To AEAUH)', '');
      const withHub = [...read.slice(0, 3), '2026-11-05T01:10:00Z', ...read.slice(3)];
      expect(clocks(undefined, [...flown, hub])).toEqual(withHub);
      expect(track91Clocks([...flown, hub])).toEqual(withHub);
      // A bare-code reply whose flight from India leads to an arrival in France: the rows after the arrival.
      const arrived = [...INBOUND_CODES.tracking_events,
        row('2026-07-11T23:50:00.000000Z', 'AircraftTakeOff', 'UPLIFT', 'Office - DEL', 'Flight No: ZZ0101 (From DEL To FRA)', '')];
      expect(clocks(undefined, arrived)).toEqual(['local 2026-07-14T14:40:00', 'local 2026-07-14T07:50:00', 'local 2026-07-13T17:35:00',
        '2026-07-12T18:40:00Z', '2026-07-11T23:50:00+05:30', '2026-07-10T08:15:00Z', '2026-07-08T05:40:00Z']);
    });

    it("keeps India's clock after a domestic flight or a flight back to India", () => {
      const domestic = [
        row('2026-11-02T05:40:00.000000Z', 'ItemBooked', 'ITEM_BOOK', 'Example GPO', '', '110001'),
        row('2026-11-03T02:15:00.000000Z', 'AircraftTakeOff', 'UPLIFT', 'Office - BOM', 'Flight No: ZZ0101 (From BOM To DEL)', ''),
        row('2026-11-03T11:00:00.000000Z', 'ItemReceived', 'ITEM_RECEIVE', 'Example Sorting Office', '', '110002'),
      ];
      const domesticRead = ['2026-11-03T11:00:00Z', '2026-11-03T02:15:00+05:30', '2026-11-02T05:40:00Z'];
      expect(clocks(undefined, domestic)).toEqual(domesticRead);
      expect(track91Clocks(domestic)).toEqual(domesticRead);
      // Sent back from London: no row after the take-off from India is read abroad.
      const back = [...flown,
        row('2026-11-09T22:30:00.000000Z', 'AircraftTakeOff', 'UPLIFT', 'Office - LHR', 'Flight No: ZZ0203 (From LHR To DEL)', ''),
        row('2026-11-10T09:00:00.000000Z', 'ItemReceived', 'ITEM_RECEIVE', 'EXAMPLE FOREIGN POST OFFICE')];
      const backRead = ['2026-11-10T09:00:00Z', '2026-11-09T22:30:00+00:00', '2026-11-05T16:15:00Z', '2026-11-05T11:00:00Z', ...read.slice(2)];
      expect(clocks(undefined, back)).toEqual(backRead);
      expect(track91Clocks(back)).toEqual(backRead);
    });
  });
});

describe('India Post Livewire session', () => {
  it('uses a recently synced cached response without unnecessary polling', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      pageHtml(SAMPLE_NUMBER, 'Completed', trackingHistoryHtml(SAMPLE_NUMBER, undefined, '2026-09-01T12:00:00Z')),
    ));

    await expect(new IndiaPostTracker({ fetcher, now: () => new Date('2026-09-01T12:20:00Z') }).fetch(SAMPLE_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('refreshes a stale cached response the way the page\'s Refresh button does', async () => {
    const stale = [structuredClone(EXPORT_CUSTOMS.tracking_events[0]!)];
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'Completed',
        trackingHistoryHtml(SAMPLE_NUMBER, stale, '2026-06-01T10:00:00Z'))))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'Processing', { dispatches: [{ name: 'consignment_created', params: [] }] }))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'Completed', {
        html: trackingHistoryHtml(SAMPLE_NUMBER, EXPORT_CUSTOMS.tracking_events, EXPORT_CUSTOMS.synced_at),
      }));

    const result = await new IndiaPostTracker({ fetcher, pollIntervalMs: 0, now: () => new Date('2026-06-20T08:05:00Z') })
      .fetch(SAMPLE_NUMBER);
    expect(result).toMatchObject({ last_status_text: 'Transferred to Office of Exchange', source_synced_at: '2026-06-20T08:00:00Z' });
    expect(result.events).toHaveLength(7);
    const refresh = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(refresh.components[0].calls).toEqual([{
      path: '', method: '__dispatch', params: ['refresh_consignment', { userTimezone: 'Europe/Zurich' }],
    }]);
    expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body)).components[0].calls[0].method).toBe('fetchStatus');
  });

  it('keeps the cached history when a refresh fails', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'Completed', trackingHistoryHtml())))
      .mockResolvedValueOnce(new Response('<title>Just a moment...</title>', { status: 403 }));

    // No synced_at at all cannot prove freshness either.
    await expect(new IndiaPostTracker({ fetcher }).fetch(SAMPLE_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the cached history without a refresh when the page asks for Turnstile', async () => {
    const widget = '<div class="cf-turnstile" data-sitekey="synthetic"></div>';
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'Completed', trackingHistoryHtml() + widget)));

    await expect(new IndiaPostTracker({ fetcher }).fetch(SAMPLE_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects without another poll when the caller cancels during a refresh', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'Completed', trackingHistoryHtml())))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'Processing'));
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const controller = new AbortController();
    const cancelled = new Error('caller cancelled');

    const lookup = new IndiaPostTracker({ fetcher, pollIntervalMs: 60_000 }).fetch(SAMPLE_NUMBER, { signal: controller.signal });
    await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 60_000));
    controller.abort(cancelled);

    await expect(lookup).rejects.toBe(cancelled);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the cached history when the deadline passes during a refresh', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'Completed', trackingHistoryHtml())))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'Processing'));
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const controller = new AbortController();

    const lookup = new IndiaPostTracker({ fetcher, pollIntervalMs: 60_000 }).fetch(SAMPLE_NUMBER, { signal: controller.signal });
    await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 60_000));
    // What the runner's step signal does when the lookup budget is spent.
    controller.abort(new DOMException('Timed out', 'TimeoutError'));

    await expect(lookup).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('submits and polls a new valid-shaped wrong number into a clean 404', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(WRONG_VALID_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(WRONG_VALID_NUMBER, 'Processing'))
      .mockResolvedValueOnce(livewireResponse(WRONG_VALID_NUMBER, 'Completed', {
        dispatches: [{
          name: 'consignment_not_found',
          params: { consignment_number: WRONG_VALID_NUMBER },
        }],
        html: trackingHistoryHtml(WRONG_VALID_NUMBER),
      }));

    await expect(new IndiaPostTracker({
      fetcher,
      pollIntervalMs: 0,
      maxPollAttempts: 2,
    }).fetch(WRONG_VALID_NUMBER)).rejects.toBeInstanceOf(NotFoundError);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/track?');
    expect(String(fetcher.mock.calls[1]?.[0])).toBe('https://myspeedpost.com/livewire/update');
    expect(String(fetcher.mock.calls[2]?.[0])).toBe('https://myspeedpost.com/livewire/update');

    const submitted = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(submitted.components[0].calls.map((call: { method: string }) => call.method))
      .toEqual(['__dispatch', 'submit']);
    const polled = JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body));
    expect(polled.components[0].calls).toEqual([{
      path: '',
      method: 'fetchStatus',
      params: [],
    }]);
  });

  it('follows MySpeedPost to track91 for the same number, submits there and polls its worker', async () => {
    const redirect = (number: string) => ({ xjs: [{ expression: '(url) => {}', params: [`https://track91.com/india-post/track?n=${number}&ref=redirect.myspeedpost.com`] }] });
    const track91Page = `<html><head><meta name="csrf-token" content="${CSRF_TOKEN}"></head><body>
      <div data-update-uri="https://track91.com/livewire-0a1b2c3d/update"></div>
      <div wire:snapshot="${escapeAttribute(track91Snapshot(SAMPLE_NUMBER, { autoTrack: true }))}"></div></body></html>`;
    const update = (data: Record<string, unknown>) => new Response(JSON.stringify({ components: [{ snapshot: track91Snapshot(SAMPLE_NUMBER, data), effects: {} }] }));
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'New', redirect(SAMPLE_NUMBER)))
      .mockResolvedValueOnce(new Response(track91Page))
      .mockResolvedValueOnce(update({ workerPolling: true }))
      .mockResolvedValueOnce(update({ result: [track91Result(), { s: 'arr' }] }));
    const result = await new IndiaPostTracker({ fetcher, pollIntervalMs: 0, workerPollIntervalMs: 0 }).fetch(SAMPLE_NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-07-19T14:04:00', source_synced_at: '2026-07-20T01:00:00+01:00' });
    expect(fetcher.mock.calls.map(([url]) => String(url).replace(/\?.*/, ''))).toEqual([
      'https://myspeedpost.com/track', 'https://myspeedpost.com/livewire/update', 'https://track91.com/india-post/track',
      'https://track91.com/livewire-0a1b2c3d/update', 'https://track91.com/livewire-0a1b2c3d/update',
    ]);
    const calls = [3, 4].map((index) => JSON.parse(String(fetcher.mock.calls[index]?.[1]?.body)).components[0].calls[0].method);
    expect(calls).toEqual(['submitTrackRequest', 'pollWorkerStatus']);

    // A script effect for another number, or a worker that stops without a result, proves nothing.
    const other = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'New', redirect(WRONG_VALID_NUMBER)));
    await expect(new IndiaPostTracker({ fetcher: other, pollIntervalMs: 0 }).fetch(SAMPLE_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const stopped = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'New', redirect(SAMPLE_NUMBER)))
      .mockResolvedValueOnce(new Response(track91Page))
      .mockResolvedValueOnce(update({ errorCode: 'failed' }));
    await expect(new IndiaPostTracker({ fetcher: stopped, pollIntervalMs: 0, workerPollIntervalMs: 0 }).fetch(SAMPLE_NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it("reads track91's failed check as not found only when its worker could not find the consignment", () => {
    const failed = (fields: Record<string, unknown>) => parseIndiaPostTrack91Result({
      ...track91Result(), success: false, events: [], events_count: 0, is_tracked: false, ...fields,
    }, SAMPLE_NUMBER);
    expect(() => failed({ error: 'Consignment Not Found', error_code: 'not_found', latest_check_failed: false })).toThrow(NotFoundError);
    expect(() => failed({ error_code: 'not_found', latest_check_failed: true })).toThrow(IndeterminateError);
    expect(() => failed({ error_code: 'timeout' })).toThrow(IndeterminateError);
    expect(() => parseIndiaPostTrack91Result({ ...track91Result(), events: [] }, SAMPLE_NUMBER)).toThrow(SchemaError);
  });

  it('reads track91\'s events as MySpeedPost\'s rows, abroad after the latest flight on the wall clock', () => {
    const result = parseIndiaPostTrack91Result(track91Result(), SAMPLE_NUMBER);
    expect(result.events?.map((event) => [event.time ?? `local ${String(event.local_time)}`, event.description])).toEqual([
      ['local 2026-07-19T14:04:00', 'Item Received'],
      ['2026-07-18T04:56:00Z', 'Mail Arrived'],
      // The take-off keeps its airport's clock, as on MySpeedPost's page.
      ['2026-07-16T12:07:00+05:30', 'Flight ZZ0101 departed: Mumbai Airport (BOM) → SIN'],
      ['2026-07-15T05:05:37Z', 'Item Received'],
      ['2026-07-14T09:01:24Z', 'Item Booked'],
    ]);
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('receiver_address');
    // A flight back to India keeps India's clock for what follows.
    const back = track91Result();
    (back.events as Array<Record<string, unknown>>)[1]!.remarks = 'Flight No: ZZ0102 (From SGSIN To INBOM)';
    expect(parseIndiaPostTrack91Result(back, SAMPLE_NUMBER).events?.[0]?.time).toBe('2026-07-19T08:34:00Z');
    // Without the arrival, the take-off to a hub is the last flight: what follows is abroad, on its office's
    // wall clock, in a zone the reply does not name.
    const hub = track91Result();
    const hubEvents = hub.events as Array<Record<string, unknown>>;
    hubEvents.splice(1, 1);
    expect(parseIndiaPostTrack91Result(hub, SAMPLE_NUMBER).events?.[0]).toMatchObject({ local_time: '2026-07-19T14:04:00' });
    // Without its route either, India's label, unless the destination's post marks the row inbound.
    hubEvents[1]!.remarks = null;
    expect(parseIndiaPostTrack91Result(hub, SAMPLE_NUMBER).events?.[0]?.time).toBe('2026-07-19T08:34:00Z');
    hubEvents[0]!.event = 'Item received at office of exchange (Inb)';
    expect(parseIndiaPostTrack91Result(hub, SAMPLE_NUMBER).events?.[0]).toMatchObject({ local_time: '2026-07-19T14:04:00' });
    expect(parseIndiaPostTrack91Result(hub, SAMPLE_NUMBER).events?.[0]).not.toHaveProperty('time');
    expect(() => parseIndiaPostTrack91Result(track91Result(WRONG_VALID_NUMBER), SAMPLE_NUMBER)).toThrow(SchemaError);
  });

  it('gives the destination\'s PIN from track91, and neither the post office beside it nor the delivering office\'s', () => {
    const read = (destination: Record<string, unknown>) => parseIndiaPostTrack91Result(
      { ...track91Result(), destination: [destination, { s: 'arr' }], delivered_postal_code: '100002' }, SAMPLE_NUMBER);
    const result = read({ address: 'EXAMPLE BAZAR SO', postal_code: '100001' });
    expect(result.receiver_address).toBe('100001');
    expect(viewerText(result)).not.toContain('100001');
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE BAZAR|100002/);
    expect(read({ address: 'EXAMPLE BAZAR SO', postal_code: null })).not.toHaveProperty('receiver_address');
  });

  it('reads the destination post\'s delivery track91 words "Delivered" as delivered, on the wall clock abroad', () => {
    const done = track91Result();
    (done.events as Array<Record<string, unknown>>).unshift({
      event_code: 'delivered', event: 'Delivered', tracked_at: '2026-07-20T00:16:00+01:00', location: { address: '' }, remarks: null,
    });
    const result = parseIndiaPostTrack91Result(done, SAMPLE_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', stage: 'delivered', local_time: '2026-07-20T04:46:00' });
  });

  it('reads a take-off track91 words in prose on its airport\'s clock too', () => {
    const prose = track91Result();
    (prose.events as Array<Record<string, unknown>>)[2] = {
      event_code: 'in_transit', event: 'Aircraft Departure', tracked_at: '2026-07-16T13:07:00+01:00', location: { address: 'Office - BOM' }, remarks: null,
    };
    expect(parseIndiaPostTrack91Result(prose, SAMPLE_NUMBER).events?.[2]).toMatchObject({
      time: '2026-07-16T12:07:00+05:30', description: 'Aircraft Departure', location: 'Mumbai Airport (BOM), India', provider_code: 'AircraftTakeOff',
    });
  });

  it("reads a landing and the mail's hand-over track91 words in prose on their airport's clock", () => {
    const prose = track91Result();
    const flight = (trackedAt: string, event: string, office: string, route: string) =>
      ({ event_code: 'in_transit', event, tracked_at: trackedAt, location: { address: office }, remarks: `Flight No: ${route}` });
    prose.events = [
      // Zurich's 11:20 and 08:45, labelled UTC as every row is.
      flight('2026-07-18T12:20:00+01:00', 'Handed over to Airport facility by Airlines', 'Office - INDEL', 'ZZ0101 (From INDEL To CHZRH)'),
      flight('2026-07-18T09:45:00+01:00', 'Aircraft arrival in Transit country', 'Office - DEL', 'ZZ0101 (From DEL To ZRH)'),
      flight('2026-07-18T03:15:00+01:00', 'Aircraft Departure', 'Office - DEL', 'ZZ0101 (From DEL To ZRH)'),
      // Two hours and a quarter after it left Mumbai, not seven and three quarters.
      flight('2026-07-17T14:30:00+01:00', 'Aircraft arrival in Transit country', 'Office - BOM', 'ZZ0100 (From BOM To DEL)'),
      flight('2026-07-17T12:15:00+01:00', 'Aircraft Departure', 'Office - BOM', 'ZZ0100 (From BOM To DEL)'),
      flight('2026-07-17T09:05:00+01:00', 'Handed over to Airport facility by Airlines', 'Office - INBOM', 'ZZ0100 (From INBOM To INDEL)'),
    ];
    // The code stays track91's, by which a row stored under UTC is taken over.
    expect(parseIndiaPostTrack91Result(prose, SAMPLE_NUMBER).events?.map((event) => [event.time, event.provider_code])).toEqual([
      ['2026-07-18T11:20:00+02:00', 'Handed over to Airport facility by Airlines'],
      ['2026-07-18T08:45:00+02:00', 'Aircraft arrival in Transit country'],
      ['2026-07-18T02:15:00+05:30', 'AircraftTakeOff'],
      ['2026-07-17T13:30:00+05:30', 'Aircraft arrival in Transit country'],
      ['2026-07-17T11:15:00+05:30', 'AircraftTakeOff'],
      ['2026-07-17T08:05:00+05:30', 'Handed over to Airport facility by Airlines'],
    ]);
  });

  it('reads the scans after a bag track91 words as unloaded abroad on that country\'s wall clock', () => {
    const prose = track91Result();
    const events = prose.events as Array<Record<string, unknown>>;
    events[0] = { ...events[0], event: 'Item received at office of exchange (Inb)' };
    events[1] = { ...events[1], event: 'Bag unloaded at destination Airport' };
    expect(parseIndiaPostTrack91Result(prose, SAMPLE_NUMBER).events?.slice(0, 2)
      .map((event) => [event.time ?? `local ${String(event.local_time)}`, event.provider_code])).toEqual([
      // India's 14:04 is the exchange office's own clock, not 08:34Z.
      ['local 2026-07-19T14:04:00', 'ItemReceived'],
      ['2026-07-18T04:56:00Z', 'Bag unloaded at destination Airport'],
    ]);
  });

  it('reads the history a page in another state still carries, and is inconclusive without one', async () => {
    const withHistory = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      pageHtml(SAMPLE_NUMBER, 'Failed', trackingHistoryHtml(SAMPLE_NUMBER, undefined, '2026-09-01T12:00:00Z')),
    ));
    await expect(new IndiaPostTracker({ fetcher: withHistory }).fetch(SAMPLE_NUMBER))
      .resolves.toMatchObject({ status: 'delivered', source_synced_at: '2026-09-01T12:00:00Z' });
    expect(withHistory).toHaveBeenCalledTimes(1);

    const bare = vi.fn<typeof fetch>().mockResolvedValue(new Response(pageHtml(SAMPLE_NUMBER, 'Failed')));
    const error: unknown = await new IndiaPostTracker({ fetcher: bare }).fetch(SAMPLE_NUMBER).catch((caught: unknown) => caught);
    expect(carrierErrorKind(error)).toBe('indeterminate');
    expect(String(error)).toContain('in the Failed state');
  });

  it('stops polling at another state without naming what it cannot read', async () => {
    const poll = (effects: Record<string, unknown>) => vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'Processing'))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'Queued <b>', effects));

    const bare = poll({});
    const error: unknown = await new IndiaPostTracker({ fetcher: bare, pollIntervalMs: 0 }).fetch(SAMPLE_NUMBER)
      .catch((caught: unknown) => caught);
    expect(carrierErrorKind(error)).toBe('indeterminate');
    expect(String(error)).toContain('in the unrecognised state');
    expect(bare).toHaveBeenCalledTimes(3);

    const withHistory = poll({ html: trackingHistoryHtml() });
    await expect(new IndiaPostTracker({ fetcher: withHistory, pollIntervalMs: 0 }).fetch(SAMPLE_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
  });

  it('keeps Cloudflare and malformed pages retryable instead of reporting not found', async () => {
    const challenged = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      '<title>Just a moment...</title>',
      { status: 403, headers: { 'CF-Mitigated': 'challenge' } },
    ));
    await expect(new IndiaPostTracker({ fetcher: challenged }).fetch(SAMPLE_NUMBER))
      .rejects.toBeInstanceOf(IndiaPostChallengeError);

    const malformed = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>maintenance</html>'));
    await expect(new IndiaPostTracker({ fetcher: malformed }).fetch(SAMPLE_NUMBER))
      .rejects.toThrow('tracking component');
  });

  it('reports a rate limit and the Turnstile check that follows it, never not found', async () => {
    const limited = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'New', {
        dispatches: [
          { name: 'set_consignment_number', params: { consignment_number: SAMPLE_NUMBER } },
          { name: 'log_event', params: { name: 'tracking_rate_limited' } },
        ],
      }));
    const error: unknown = await new IndiaPostTracker({ fetcher: limited, pollIntervalMs: 0 }).fetch(SAMPLE_NUMBER)
      .catch((caught: unknown) => caught);
    expect(carrierErrorKind(error)).toBe('rate_limited');
    expect(limited).toHaveBeenCalledTimes(2);

    const widget = '<div class="cf-turnstile" data-sitekey="synthetic"></div>';
    const gated = vi.fn<typeof fetch>().mockResolvedValue(new Response(pageHtml(SAMPLE_NUMBER, 'New', widget)));
    await expect(new IndiaPostTracker({ fetcher: gated }).fetch(SAMPLE_NUMBER))
      .rejects.toBeInstanceOf(IndiaPostChallengeError);
    expect(gated).toHaveBeenCalledTimes(1);

    const reset = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(pageHtml(SAMPLE_NUMBER, 'New')))
      .mockResolvedValueOnce(livewireResponse(SAMPLE_NUMBER, 'New', { dispatches: [{ name: 'turnstile-reset', params: [] }] }));
    await expect(new IndiaPostTracker({ fetcher: reset, pollIntervalMs: 0 }).fetch(SAMPLE_NUMBER))
      .rejects.toBeInstanceOf(IndiaPostChallengeError);
  });

  it('reads an ordinary page carrying Cloudflare\'s passive detection loader', async () => {
    const loader = '<script>window.__CF$cv$params={r:\'0\',t:\'0\'};var a=document.createElement(\'script\');'
      + 'a.src=\'/cdn-cgi/challenge-platform/scripts/jsd/main.js\';document.head.appendChild(a);</script>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(pageHtml(SAMPLE_NUMBER, 'Completed',
      trackingHistoryHtml(SAMPLE_NUMBER, undefined, '2026-09-01T12:00:00Z') + loader)));

    await expect(new IndiaPostTracker({ fetcher, now: () => new Date('2026-09-01T12:20:00Z') }).fetch(SAMPLE_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
  });
});

it('keeps the clock of an intermediate track91 ground scan after another arrival', () => {
  const result = track91Result();
  const rows = result.events as Record<string, unknown>[];
  rows[1]!.remarks = 'Flight No: ZZ0102 (From BOM To SIN)';
  const received = () => parseIndiaPostTrack91Result(result, SAMPLE_NUMBER).events?.find(e => e.description === 'Item Received')?.time;
  const before = received();
  expect(before).toBeTruthy();
  rows.unshift({ ...rows[1], tracked_at: '2026-07-20T09:34:00+01:00', remarks: 'Flight No: ZZ0103 (From SIN To DXB)' });
  expect(received()).toBe(before);
});

it('marks track91 history truncated at either the output or input cap', () => {
  const result = track91Result();
  const first = (result.events as Record<string, unknown>[])[0]!;
  for (const [count, distinct] of [[100, 100], [101, 101], [501, 1]] as const) {
    result.events = Array.from({ length: count }, (_, i) => ({ ...first,
      tracked_at: new Date(Date.UTC(2026, 10, 1, 0, i % distinct)).toISOString() }));
    const parsed = parseIndiaPostTrack91Result(result, SAMPLE_NUMBER);
    expect(parsed.events).toHaveLength(Math.min(distinct, 100));
    expect(Boolean(parsed.history_truncated)).toBe(count > 100);
  }
});
