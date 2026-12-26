import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { keepAdapterHolds, resetAdapterHolds, serviceTag, type AdapterHold } from '../../core/runner/holds.js';
import { BudgetExceededError, TransportError } from '../../core/errors/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { TrawlClient } from '../../core/transport/index.js';
import { dateLocalClocks } from '../../places/index.js';
import { adapter, normalizeUSPSNumber, parseUSPSTrackingHtml, USPSTracker, uspsTrackingUrl } from './adapter.js';
import { uspsPartnerZone } from './clock.js';
import { uspsStage, uspsStatus } from './status.js';

// 9400111899223397910421 and 9400111899223397910438 are made-up numbers in
// USPS's published format. No real shipment, recipient or signatory appears
// in this file.
const DELIVERED_NUMBER = '9400111899223397910421';
const IN_TRANSIT_NUMBER = '9400111899223397910438';
const TRAWL_URL = 'http://trawl.internal:8191';
// Reads pause per browser service after a run of outage redirects, so a test that meets them asks its own.
let services = 0;
const ownTrawl = () => new TrawlClient(`http://trawl-${++services}.internal:8191`);
const DELIVERED_PAGE = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const IN_TRANSIT_PAGE = readFileSync(new URL('./fixtures/in-transit.html', import.meta.url), 'utf8');
const TIMELINE_PAGE = readFileSync(new URL('./fixtures/timeline.html', import.meta.url), 'utf8');
const ESTIMATE_PAGE = readFileSync(new URL('./fixtures/estimate.html', import.meta.url), 'utf8');
const HEADER_ONLY_PAGE = '<html><head><title>USPS Tracking® | USPS</title></head><body><div class="Widgets_Container"><div id="g-navigation">Navigation</div></div></body></html>';
// The bot check's interstitial: no title, no content, one inline script (synthetic here).
const HEAD_ONLY_PAGE = '<!DOCTYPE html><html lang="en"><head><title>USPS Tracking® | USPS</title><script src="scripts/libs/jquery.min.js"></script></head></html>';
const INTERSTITIAL_PAGE = '<!DOCTYPE html><html><head><title></title><style>html, body { margin: 0; }</style></head><body><script>(function () { /* synthetic check */ })();</script></body></html>';
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function stepRecorder(): { recorder: StepRecorder; records: string[] } {
  const records: string[] = [];
  return {
    records,
    recorder: {
      step: (record) => records.push(`${record.step}:${record.outcome}`),
      lookup: (record) => records.push(`lookup:${record.finalStep}:${record.outcome}`),
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('USPS international numbers', () => {
  // Synthetic S10 serial; the check digit is independent of the country suffix.
  it.each(['CN', 'GB', 'CH', 'US'])('accepts a valid postal number issued in %s', (country) => {
    const raw = `lz 123.456-785 ${country.toLowerCase()}`;
    const expected = `LZ123456785${country}`;
    expect(normalizeUSPSNumber(raw)).toBe(expected);
    expect(uspsTrackingUrl(raw)).toBe(`https://tools.usps.com/tracking/${expected}`);
  });

  it.each(['LZ123456789CN', 'LZ123456789US', 'LZ12345678CN', 'LZ123456785C'])(
    'rejects invalid international number %s before making a request', async (number) => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
      const lookup = new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(number);
      await expect(lookup).rejects.toThrow('checksum-valid UPU S10');
      await expect(lookup).rejects.toMatchObject({ kind: 'invalid_input' });
      expect(fetcher).not.toHaveBeenCalled();
    });
});

describe('USPS status vocabulary', () => {
  it('maps the wording, and nothing else', () => {
    expect(uspsStage('Delivered, In/At Mailbox')).toBe('delivered');
    expect(uspsStage('Tendered to Agent for Final Delivery, SAMPLE CITY, FL 00000')).toBe('delivered');
    expect(uspsStage('Delivered, To Original Sender')).toBe('returned');
    // Labels of USPS's list of scan events, by the status category it files them under.
    for (const [label, stage] of [['Out for Redelivery', 'out_for_delivery'], ['Prepared for Redelivery', 'in_transit'], ['Redelivery Scheduled', 'in_transit'],
      ['Picked Up, Smart Parcel Locker', 'delivered'], ['Received by U.S. Postal Service from U.S. Customs', 'in_transit'],
      ['Undeliverable to Recipient by Agent', 'failed_attempt'], ['Disposed by Post Office', 'exception'], ['Arrived at Mail Recovery Center', 'exception'],
      ['Intercepted', 'exception'], ['Item Overweight, Pick up at Facility', 'exception'], ['Oversize / Overweight item picked up by customer', 'exception']] as const) {
      expect(uspsStage(label), label).toBe(stage);
    }
    for (const notice of ['Reminder to Schedule Redelivery of your item before March 12, 2025', 'Missing Mail Search Request Closed']) {
      expect(statusMapAnswer({ carrier: 'usps', description: notice }), notice).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(uspsStage('Tendered to Postal Service')).toBe('accepted');
    expect(uspsStage('Out for Delivery')).toBe('out_for_delivery');
    expect(uspsStage('Notice Left')).toBe('failed_attempt');
    // A Post Office counter's receipt for an item handed in, before "Departed Post Office".
    expect(uspsStage('USPS electronic receipt of item for mailing')).toBe('accepted');
    expect(uspsStage('Insufficient Address')).toBe('failed_attempt');
    expect(uspsStage('Addressee not available - Will attempt delivery on next working day')).toBe('failed_attempt');
    // An address whose house number does not exist, and a round ended for a redelivery the next business day, also with
    // the place an aggregator repeats after them.
    expect(uspsStage('No Such Number')).toBe('failed_attempt');
    expect(uspsStage('Redelivery Scheduled for Next Business Day')).toBe('failed_attempt');
    expect(statusMapAnswer({ carrier: 'usps', description: 'No Such Number, SAMPLE CITY, CA 90000' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'usps', description: 'Redelivery Scheduled for Next Business Day, SAMPLE CITY, CA 90000' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // A round closed at the end of the day without an attempt, as Awaiting Delivery is.
    expect(uspsStage('Rescheduled to Next Delivery Day')).toBe('in_transit');
    // So is one the local weather put off.
    expect(uspsStage('Delivery Delay, Local Weather Issue')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'usps', description: 'DELIVERY DELAY, LOCAL WEATHER ISSUE, SAMPLE CITY, CA 90000' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // International mail: the destination post's unsuccessful delivery.
    expect(uspsStage('Attempted Delivery Abroad')).toBe('failed_attempt');
    expect(statusMapAnswer({ carrier: 'usps', description: 'attempted delivery abroad' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(uspsStage('Refused')).toBe('exception');
    // An expired mail-forwarding order: USPS cannot forward the item and returns it to the sender. A forwarded item moves on.
    expect(uspsStage('Forward Expired')).toBe('exception');
    expect(statusMapAnswer({ carrier: 'usps', description: 'FORWARD EXPIRED' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(uspsStage('Forwarded')).toBe('in_transit');
    // An addressee gone without a forwarding order: nothing is left to resolve, so the item goes back too.
    expect(uspsStage('Moved, Left no Address')).toBe('exception');
    expect(statusMapAnswer({ carrier: 'usps', description: 'MOVED, LEFT NO ADDRESS, SAMPLE CITY, CA 90000' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(uspsStage('Moved')).toBeNull();
    expect(uspsStage('Pre-Shipment')).toBe('registered');
    // A label printed at the counter, dated by its day alone; the scan of the item that follows is the acceptance.
    expect(uspsStage('Shipping Label Printed at Post Office')).toBe('registered');
    expect(uspsStage('Available for Pickup')).toBe('ready_for_pickup');
    // The destination post holding international mail until the recipient pays its import charges.
    expect(uspsStage('Payment of charges - Item being held, addressee being notified')).toBe('customs');
    // The delivering post office's arrival comes before the delivery round; a held parcel waits for collection.
    expect(uspsStage('Arrived at Post Office')).toBe('in_transit');
    // A cleared customs line, in either word order, is a step in transit.
    expect(uspsStage('Cleared Customs')).toBe('in_transit');
    expect(uspsStage('Held at Delivery Office pending customs clearance')).toBe('customs');
    expect(uspsStage('Customs Clearance')).toBe('customs');
    expect(uspsStage('Held at Post Office, At Customer Request')).toBe('ready_for_pickup');
    // A destination post's delivery office has the item before its round; the scans before it tell a wait for the recipient.
    expect(uspsStage('Held at Delivery Depot/Delivery Office')).toBe('in_transit');
    expect(uspsStage('Accepted at USPS Origin Facility')).toBe('accepted');
    expect(uspsStage('Acceptance')).toBe('accepted');
    expect(uspsStage('Acceptance Pending')).toBe('registered');
    // USPS has the shipment the item came in, and has not scanned the item itself yet.
    expect(uspsStage('Shipment Received, Package Acceptance Pending')).toBe('accepted');
    // A shipping partner holds the item before USPS does: its pickup accepts it and its facilities move it.
    // "USPS Awaiting Item" does not make those scans a label, as it does a label's.
    expect(uspsStage('Departed Shipping Partner Facility')).toBe('in_transit');
    expect(uspsStage('Departed Shipping Partner Facility, USPS Awaiting Item')).toBe('in_transit');
    expect(uspsStage('Arrived Shipping Partner Facility, USPS Awaiting Item')).toBe('in_transit');
    expect(uspsStage('Picked Up by Shipping Partner, USPS Awaiting Item')).toBe('accepted');
    expect(uspsStage('Departed Shipping Partner Facility -> Your item departed a shipping partner facility at 6:00 pm on November 18, 2026 in EXAMPLE CITY, KY 12345. A delivery date will be provided when USPS receives the package.')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'usps', description: 'departed shipping partner facility, usps awaiting item' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(uspsStage('Shipping Label Created, USPS Awaiting Item')).toBe('registered');
    expect(uspsStage('Arrived at USPS Facility')).toBe('in_transit');
    expect(uspsStage('Arrived at USPS Regional Facility')).toBe('in_transit');
    // The international service center's export dispatch, before the flight abroad.
    expect(uspsStage('International Dispatch Ready')).toBe('in_transit');
    // A delivery day ended without a delivery scan: the delivery moves to the next business day.
    expect(uspsStage('Awaiting Delivery')).toBe('in_transit');
    expect(uspsStage('Awaiting Delivery Scan')).toBe('in_transit');
    expect(uspsStatus('Delivered')).toBe('delivered');
    expect(uspsStatus('Out for Delivery')).toBe('out_for_delivery');
    // Unrecognized wording only means "moving" once the shipment has scans.
    expect(uspsStatus('Wording USPS has not used before')).toBe('unknown');
    expect(uspsStatus('Wording USPS has not used before', true)).toBe('in_transit');
    expect(uspsStage('Wording USPS has not used before')).toBeNull();
  });
});

describe('USPS stored scans', () => {
  it('takes a delivery that says where the item was left, or its ZIP, for the one stored without them', () => {
    const matches = sameInstantIdentityPolicy('usps', { supportsScanMatching: true })!.matches!;
    const scan = (description: string, location = 'EXAMPLE CITY, CA 00000', stage = 'delivered') => ({ stage, description, location, providerCode: '' });
    expect(matches(scan('Delivered, Left with Individual. Signed for by JANE EXAMPLE'), scan('Delivered'))).toBe(true);
    expect(matches(scan('Delivered, In/At Mailbox'), scan('Delivered', 'EXAMPLE CITY, CA'))).toBe(true);
    expect(matches(scan('Arrived at USPS Facility', undefined, 'in_transit'), scan('Arrived at USPS Facility', 'EXAMPLE CITY, CA', 'in_transit'))).toBe(true);
    // Another sentence, city, ZIP or stage is another scan's.
    expect(matches(scan('Delivered, In/At Mailbox'), scan('Delivered, Front Door/Porch'))).toBe(false);
    expect(matches(scan('Delivered, In/At Mailbox'), scan('Delivered', 'OTHER CITY, CA 00000'))).toBe(false);
    expect(matches(scan('Delivered, In/At Mailbox'), scan('Delivered', 'EXAMPLE CITY, CA 00001'))).toBe(false);
    expect(matches(scan('Out for Delivery', undefined, 'out_for_delivery'), scan('Delivered'))).toBe(false);
    // The post office's address and hours were once kept as the place.
    const waits = (location: string) => scan('Available for Pickup', location, 'ready_for_pickup');
    const office = waits('EXAMPLE CITY 12 E EXAMPLE ST EXAMPLE CITY CA 90001-9998 Mon-Fri 9:00 AM-4:30 PMSat 10:00 AM-11:30 AM');
    expect(matches(waits('EXAMPLE CITY, CA 90001'), office)).toBe(true);
    expect(matches(waits('OTHER CITY, CA 90001'), office)).toBe(false);
    // So was the number of a mail bag abroad.
    const abroad = (location: string) => scan('Processed Through Facility', location, 'in_transit');
    expect(matches(abroad('TOKYO, JAPAN'), abroad('TOKYO INT V BAG 9, JAPAN'))).toBe(true);
    expect(matches(abroad('OSAKA, JAPAN'), abroad('TOKYO INT V BAG 9, JAPAN'))).toBe(false);
  });
});

describe('USPS rendered page', () => {
  it('reads current and collapsed timeline scans without letting old exceptions override delivery', () => {
    const result = parseUSPSTrackingHtml(TIMELINE_PAGE, DELIVERED_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_status_text: 'Delivered, Left with Individual. Signed for by JANE EXAMPLE', signed_by: 'JANE EXAMPLE',
      last_update: '2025-03-14T12:17:00-04:00', expected_delivery: null });
    expect(result.events).toHaveLength(5);
    expect(result.events?.map(event => event.description)).toEqual([
      'Delivered, Left with Individual. Signed for by JANE EXAMPLE', 'Out for Delivery', 'Notice Left (No Authorized Recipient Available)',
      'In Transit, Arriving On Time', 'Accepted at USPS Origin Facility',
    ]);
    expect(result.events?.[2]!.stage).toBe('failed_attempt');
    expect(result.events?.[3]).toEqual({ description: 'In Transit, Arriving On Time',
      local_time: '2025-03-12T16:31:00', stage: 'in_transit' });
    expect(result.events?.[4]!.time).toBe('2025-03-11T21:45:00-07:00');
  });

  it('reads USPS taking over a parcel its shipping partner already moved as transit', () => {
    const scan = (detail: string, date: string) => `<div class="tb-step collapsed"><div><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">${date}</p></div></div>`;
    const steps = TIMELINE_PAGE.slice(TIMELINE_PAGE.indexOf('<div class="tb-step current-step">'), TIMELINE_PAGE.indexOf('<div class="tb-step"><p'));
    const page = TIMELINE_PAGE.replace('<div class="banner-header">Delivered</div>', '<div class="banner-header">In Transit</div>')
      .replace(steps, `<div class="tb-step current-step"><p class="tb-status">Accepted</p><p class="tb-status-detail">USPS in possession of item</p>`
        + '<p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">March 13, 2025 9:58 AM</p></div>'
        + scan('Departed Shipping Partner Facility', 'March 12, 2025 12:24 PM') + scan('Picked Up by Shipping Partner', 'March 11, 2025 2:18 PM'));
    const result = parseUSPSTrackingHtml(page, DELIVERED_NUMBER);
    expect(result.current_stage).toBe('in_transit');
    expect(result.events?.map(event => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted']);
    // Without the partner's transit, USPS's own possession scan stays the acceptance.
    const alone = parseUSPSTrackingHtml(page.replace(scan('Departed Shipping Partner Facility', 'March 12, 2025 12:24 PM'), ''), DELIVERED_NUMBER);
    expect(alone.current_stage).toBe('accepted');
    expect(alone.events?.map(event => event.stage)).toEqual(['accepted', 'accepted']);
    // Below its date, the partner's row names it.
    expect(result.shipping_partner).toBeUndefined();
    const named = parseUSPSTrackingHtml(page.replace('March 12, 2025 12:24 PM</p>', 'March 12, 2025 12:24 PM<br> Shipping Partner: EXAMPLE LOGISTICS</p>'), DELIVERED_NUMBER);
    expect(named.shipping_partner).toBe('EXAMPLE LOGISTICS');
    expect(named.events).toEqual(result.events);
  });

  it('reads the post office an item waits at as its pickup point, and its scan at the office’s town', () => {
    const office = (name: string, town = name) => `${name}\n 12 E EXAMPLE ST\n${town} CA 90001-9998\n Mon-Fri 9:00 AM-4:30 PMSat 10:00 AM-11:30 AM`;
    const step = (detail: string, place: string, date: string) => `<div class="tb-step"><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">${place}</p><p class="tb-date">${date}</p></div>`;
    const steps = TIMELINE_PAGE.slice(TIMELINE_PAGE.indexOf('<div class="tb-step current-step">'), TIMELINE_PAGE.indexOf('<div class="tb-step"><p'));
    const read = (banner: string, ...rows: string[]) => parseUSPSTrackingHtml(TIMELINE_PAGE
      .replace('<div class="banner-header">Delivered</div>', `<div class="banner-header">${banner}</div>`)
      .replace(steps, rows.join('').replace('"tb-step"', '"tb-step current-step"')), DELIVERED_NUMBER);
    const waits = step('Available for Pickup', office('SAMPLE CITY'), 'March 13, 2025 9:58 AM');
    const point = 'SAMPLE CITY Post Office\n12 E EXAMPLE ST\nSAMPLE CITY, CA 90001';
    const waiting = read('Available for Pickup', waits);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point });
    expect(waiting.events![0]).toEqual({ time: '2025-03-13T09:58:00-07:00', location: 'SAMPLE CITY, CA 90001',
      description: 'Available for Pickup', stage: 'ready_for_pickup' });
    // An office that is not named after its town keeps its street, which nothing parts from the town.
    const station = read('Available for Pickup', step('Available for Pickup', office('EXAMPLE STATION', 'SAMPLE CITY'), 'March 13, 2025 9:58 AM'));
    expect(station.pickup_point).toBe('EXAMPLE STATION Post Office\n12 E EXAMPLE ST SAMPLE CITY, CA 90001');
    expect(station.events![0]!.location).toBe('12 E EXAMPLE ST SAMPLE CITY, CA 90001');
    // The item is collected there, unless its delivery says it was left elsewhere or it goes back.
    const after = (banner: string, detail: string) => read(banner, step(detail, 'SAMPLE CITY, CA 90001', 'March 14, 2025 10:02 AM'), waits).pickup_point;
    expect(after('Delivered', 'Delivered')).toBe(point);
    expect(after('Delivered', 'Delivered, Individual Picked Up at Post Office')).toBe(point);
    expect(after('Delivered', 'Delivered, In/At Mailbox')).toBeUndefined();
    expect(after('In Transit', 'Unclaimed/Being Returned to Sender')).toBeUndefined();
    expect(after('In Transit', 'Departed USPS Facility')).toBeUndefined();
    // Any other place is left as USPS writes it.
    for (const place of ['SAMPLE CITY, CA 90001', 'LOS ANGELES CA DISTRIBUTION CENTER', 'NETHERLANDS', 'SAMPLE CITY 90001']) {
      expect(read('In Transit', step('Arrived at Facility', place, 'March 13, 2025 9:58 AM')).events![0]!.location).toBe(place);
    }
    // But for a mail bag's number.
    expect(read('In Transit', step('Processed Through Facility', 'TOKYO INT V BAG 9, JAPAN', 'March 13, 2025 9:58 AM')).events![0]!.location).toBe('TOKYO, JAPAN');
  });

  it('reads the scans after a return started as the trip back to the sender', () => {
    const scan = (detail: string, date: string) => `<div class="tb-step collapsed"><div><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">${date}</p></div></div>`;
    const steps = TIMELINE_PAGE.slice(TIMELINE_PAGE.indexOf('<div class="tb-step current-step">'), TIMELINE_PAGE.indexOf('<div class="tb-step"><p'));
    const page = (banner: string, current: string) => TIMELINE_PAGE.replace('<div class="banner-header">Delivered</div>', `<div class="banner-header">${banner}</div>`)
      .replace(steps, `<div class="tb-step current-step"><p class="tb-status">${banner}</p><p class="tb-status-detail">${current}</p>`
        + '<p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">March 14, 2025 9:58 AM</p></div>'
        + scan('Refused', 'March 12, 2025 12:40 PM') + scan('Return to Sender Processed', 'March 12, 2025 12:13 PM')
        + scan('Out for Delivery', 'March 12, 2025 8:02 AM') + scan('Insufficient Address', 'March 11, 2025 4:55 PM'));
    const back = parseUSPSTrackingHtml(page('In Transit', 'Arrived at USPS Facility'), DELIVERED_NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Arrived at USPS Facility' });
    expect(back.events?.map(event => [event.description, event.stage, event.provider_leg ?? null])).toEqual([
      ['Arrived at USPS Facility', 'exception', 'return'],
      ['Refused', 'exception', 'return'],
      ['Return to Sender Processed', 'exception', 'return'],
      ['Out for Delivery', 'out_for_delivery', null],
      ['Insufficient Address', 'failed_attempt', null],
    ]);
    expect(withReturnStates(back).events!.map(event => event.return_state ?? null)).toEqual(['under_way', 'under_way', 'under_way', null, null]);
    // The return's round missing the sender is the return under way, not a missed delivery to the recipient.
    const missed = parseUSPSTrackingHtml(page('Delivery Attempt', 'Redelivery Scheduled for Next Business Day'), DELIVERED_NUMBER);
    expect(missed).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(missed.events?.[0]).toMatchObject({ description: 'Redelivery Scheduled for Next Business Day', stage: 'exception', provider_leg: 'return' });
    const home = parseUSPSTrackingHtml(page('Delivered', 'Delivered, To Original Sender'), DELIVERED_NUMBER);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(home.events?.[0]).toMatchObject({ description: 'Returned to the sender', original_description: 'Delivered, To Original Sender',
      stage: 'returned', provider_leg: 'return' });
    expect(home).not.toHaveProperty('signed_by');
    // The same words are the return's end on a page without the scan that started it.
    const alone = parseUSPSTrackingHtml(page('Delivered', 'Delivered, To Original Sender').replace(scan('Refused', 'March 12, 2025 12:40 PM'), '')
      .replace(scan('Return to Sender Processed', 'March 12, 2025 12:13 PM'), ''), DELIVERED_NUMBER);
    expect(alone).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(alone.events?.slice(0, 2).map(event => event.stage)).toEqual(['returned', 'out_for_delivery']);
    const long = page('Delivered', 'Delivered').replace(scan('Refused', 'March 12, 2025 12:40 PM'),
      scan('Arrived at USPS Facility', 'March 13, 2025 10:00 AM').repeat(100));
    const capped = parseUSPSTrackingHtml(long, DELIVERED_NUMBER);
    expect(capped.current_stage).toBe('returned');
    expect(capped.events).toHaveLength(100);
    // Without a return, the same scans are the delivery to the recipient.
    const out = parseUSPSTrackingHtml(page('In Transit', 'Arrived at USPS Facility').replace(scan('Refused', 'March 12, 2025 12:40 PM'), '')
      .replace(scan('Return to Sender Processed', 'March 12, 2025 12:13 PM'), ''), DELIVERED_NUMBER);
    expect(out).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(out.events?.some(event => event.provider_leg)).toBe(false);
  });

  it('starts the return at an expired forwarding order after a delivery to the mailbox, and at an addressee moved without one', () => {
    const scan = (detail: string, date: string) => `<div class="tb-step collapsed"><div><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">${date}</p></div></div>`;
    const steps = TIMELINE_PAGE.slice(TIMELINE_PAGE.indexOf('<div class="tb-step current-step">'), TIMELINE_PAGE.indexOf('<div class="tb-step"><p'));
    const page = (banner: string, current: string, date: string, earlier: string) => TIMELINE_PAGE
      .replace('<div class="banner-header">Delivered</div>', `<div class="banner-header">${banner}</div>`)
      .replace(steps, `<div class="tb-step current-step"><p class="tb-status">${banner}</p><p class="tb-status-detail">${current}</p>`
        + `<p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">${date}</p></div>${earlier}`);
    const delivered = scan('Delivered, In/At Mailbox', 'March 12, 2025 1:05 PM') + scan('Out for Delivery', 'March 12, 2025 8:02 AM');
    const expired = parseUSPSTrackingHtml(page('Alert', 'Forward Expired', 'March 13, 2025 9:41 AM', delivered), DELIVERED_NUMBER);
    expect(expired).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Forward Expired' });
    expect(expired.events?.map(event => [event.description, event.stage, event.provider_leg ?? null])).toEqual([
      ['Forward Expired', 'exception', 'return'],
      ['Delivered, In/At Mailbox', 'delivered', null],
      ['Out for Delivery', 'out_for_delivery', null],
    ]);
    // The trip back that follows ends at the sender, while the delivery before the expired order stays the recipient's.
    const back = scan('Arrived at USPS Facility', 'March 16, 2025 6:20 AM') + scan('Return to Sender Processed', 'March 15, 2025 10:12 AM')
      + scan('Forward Expired', 'March 13, 2025 9:41 AM') + delivered;
    const home = parseUSPSTrackingHtml(page('Delivered', 'Delivered, To Original Sender', 'March 18, 2025 11:30 AM', back), DELIVERED_NUMBER);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(home.events?.map(event => [event.description, event.stage, event.provider_leg ?? null])).toEqual([
      ['Returned to the sender', 'returned', 'return'],
      ['Arrived at USPS Facility', 'exception', 'return'],
      ['Return to Sender Processed', 'exception', 'return'],
      ['Forward Expired', 'exception', 'return'],
      ['Delivered, In/At Mailbox', 'delivered', null],
      ['Out for Delivery', 'out_for_delivery', null],
    ]);
    // An addressee who moved without a forwarding order starts the return the same way, at the round that found them gone.
    const out = scan('Out for Delivery', 'March 12, 2025 8:02 AM');
    const moved = parseUSPSTrackingHtml(page('Alert', 'Moved, Left no Address', 'March 12, 2025 1:05 PM', out), DELIVERED_NUMBER);
    expect(moved).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Moved, Left no Address' });
    expect(moved.events?.map(event => [event.description, event.stage, event.provider_leg ?? null])).toEqual([
      ['Moved, Left no Address', 'exception', 'return'],
      ['Out for Delivery', 'out_for_delivery', null],
    ]);
  });

  it('keeps an unresolved newest scan as local time and rejects another parcel’s timeline', () => {
    const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replaceAll('EXAMPLE CITY, NY 00000', ''), DELIVERED_NUMBER);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2025-03-14T12:17:00' });
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(() => parseUSPSTrackingHtml(TIMELINE_PAGE, IN_TRANSIT_NUMBER)).toThrow('requested parcel');
  });

  it('reads the state a facility names before its kind', () => {
    for (const [facility, time] of [['EXAMPLE NY DISTRIBUTION CENTER', '2025-03-14T12:17:00-04:00'],
      ['EXAMPLE CITY CA NETWORK DISTRIBUTION CENTER', '2025-03-14T12:17:00-07:00'], ['ISC EXAMPLE CITY IL (USPS)', '2025-03-14T12:17:00-05:00'],
      ['EXAMPLE CITY PA PACKAGE SORTING CENTER', '2025-03-14T12:17:00-04:00'], ['EXAMPLE CITY LA PROCESSING CENTER', '2025-03-14T12:17:00-05:00']] as const) {
      const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', facility), DELIVERED_NUMBER);
      expect(result.events?.[0], facility).toMatchObject({ location: facility, time });
    }
    const unnamed = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', 'EXAMPLE DISTRIBUTION CENTER'), DELIVERED_NUMBER);
    expect(unnamed.events?.[0]).toMatchObject({ local_time: '2025-03-14T12:17:00' });
  });

  it('reads an hour as it was on its scan\'s day, also on the day summer time skips it', () => {
    const page = TIMELINE_PAGE.replaceAll('March 11, 2025 9:45 PM', 'March 11, 2027 2:15 AM').replaceAll(', 2025', ', 2027');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const now of ['2027-03-13T20:00:00Z', '2027-03-14T20:00:00Z', '2027-03-15T20:00:00Z']) {
        vi.setSystemTime(new Date(now));
        expect(parseUSPSTrackingHtml(page, DELIVERED_NUMBER, Date.parse(now)).events?.at(-1)?.time, now).toBe('2027-03-11T02:15:00-08:00');
      }
    } finally { vi.useRealTimers(); }
  });

  it("reads UPS's facility scan of a Ground Saver parcel on Eastern time, and another partner's on its place's clock", () => {
    // 92612900000000000000000007 is made up, in the format of the barcode UPS prints on parcels it hands to USPS.
    const at = (number: string, description: string, place: string) => parseUSPSTrackingHtml(TIMELINE_PAGE.replaceAll(DELIVERED_NUMBER, number)
      .replace(/(<p class="tb-status-detail">)[^<]*/, `$1${description}`).replace('EXAMPLE CITY, NY 00000', place), number).events?.[0];
    const departed = 'Departed Shipping Partner Facility, USPS Awaiting Item';
    for (const place of ['EXAMPLE CITY, CA 90001', 'EXAMPLE CITY, TX 75001', 'EXAMPLE CITY, NY 10001']) {
      expect(at('92612900000000000000000007', departed, place), place)
        .toMatchObject({ location: place, stage: 'in_transit', time: '2025-03-14T12:17:00-04:00' });
    }
    // USPS's own scans of the parcel are on the place's clock, as is the facility scan of a partner that is not UPS.
    expect(at('92612900000000000000000007', 'Arrived at USPS Regional Facility', 'EXAMPLE CITY, CA 90001')?.time).toBe('2025-03-14T12:17:00-07:00');
    expect(at(DELIVERED_NUMBER, departed, 'EXAMPLE CITY, CA 90001')?.time).toBe('2025-03-14T12:17:00-07:00');
    // A Mail Innovations parcel has the same number, and its arrival at a facility in the history: its scans are on the place's clock.
    const arrived = at('92612900000000000000000007', 'Arrived Shipping Partner Facility, USPS Awaiting Item', 'EXAMPLE CITY, CA 90001');
    expect(arrived?.time).toBe('2025-03-14T12:17:00-07:00');
    expect(uspsPartnerZone('92612900000000000000000007', departed, [departed, 'Out for Delivery'])).toBe('America/New_York');
    expect(uspsPartnerZone('92612900000000000000000007', departed, [departed, 'Arrived Shipping Partner Facility'])).toBeNull();
  });

  it("reads Canada Post's scans on Eastern time, placed in Canada alone or at an office of its", () => {
    for (const [place, words] of [['CANADA', 'Acceptance'], ['VANCOUVER PACIFIC PROCESSING CENTRE, CANADA', 'Processed Through Facility']] as const) {
      const page = TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', place).replace(/(<p class="tb-status-detail">)[^<]*/, `$1${words}`);
      expect(parseUSPSTrackingHtml(page, DELIVERED_NUMBER).events?.[0]).toMatchObject({ location: place, time: '2025-03-14T12:17:00-04:00' });
    }
  });

  it('reads a town of Florida\'s Panhandle on Central time, and the rest of the state on Eastern', () => {
    for (const [place, time] of [['PENSACOLA, FL 32501', '2025-03-14T12:17:00-05:00'], ['PENSACOLA FL DISTRIBUTION CENTER', '2025-03-14T12:17:00-05:00'],
      ['PENSACOLA FL PROCESSING CENTER', '2025-03-14T12:17:00-05:00'],
      ['ORLANDO, FL 32801', '2025-03-14T12:17:00-04:00'], ['EXAMPLE CITY, FL 32000', '2025-03-14T12:17:00-04:00']] as const) {
      const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', place), DELIVERED_NUMBER);
      expect(result.events?.[0], place).toMatchObject({ location: place, time });
    }
  });

  it('reads a place that gives only its ZIP code in the state of that ZIP code', () => {
    for (const [place, time] of [['EXAMPLE CITY 94000', '2025-03-14T12:17:00-07:00'], ['60000', '2025-03-14T12:17:00-05:00'],
      ['EXAMPLE CITY 10000-0000', '2025-03-14T12:17:00-04:00']] as const) {
      const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', place), DELIVERED_NUMBER);
      expect(result.events?.[0], place).toMatchObject({ location: place, time });
    }
    // A military or unassigned prefix, or a place with other digits, gives no state.
    for (const place of ['EXAMPLE 09000', 'EXAMPLE CITY 00000', 'EXAMPLE 1 60000']) {
      const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', place), DELIVERED_NUMBER);
      expect(result.events?.[0], place).toMatchObject({ local_time: '2025-03-14T12:17:00' });
    }
  });

  it('reads a scan abroad on the clock of the country it names, not on a US town of the same name', () => {
    for (const [place, time, zone] of [
      ['UNITED KINGDOM OF GREAT BRITAIN AND NORTHERN IRELAND', '2025-03-14T12:17:00+00:00', 'Europe/London'],
      ['LANGLEY HWDC, UNITED KINGDOM OF GREAT BRITAIN AND NORTHERN IRELAND', '2025-03-14T12:17:00+00:00', 'Europe/London'],
      ['NETHERLANDS', '2025-03-14T12:17:00+01:00', 'Europe/Amsterdam']] as const) {
      const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('EXAMPLE CITY, NY 00000', place), DELIVERED_NUMBER);
      expect(result.events?.[0], place).toMatchObject({ location: place, local_time: '2025-03-14T12:17:00' });
      expect(dateLocalClocks('usps', result).events?.[0], place).toMatchObject({ time, time_zone: zone, time_zone_basis: 'place' });
    }
  });

  it('keeps the day of a date-only update without inventing a clock time', () => {
    const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('March 14, 2025 12:17 PM', 'March 14, 2025'), DELIVERED_NUMBER);
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', local_time: '2025-03-14' });
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(result.events?.[0]!.raw_time).toBeUndefined();
    expect(result).toMatchObject({ last_update: null, last_update_local: '2025-03-14' });
    // Local-clock dating gives a day no instant.
    expect(dateLocalClocks('usps', result).events?.[0]).toEqual(result.events?.[0]);
    // Pre-shipment info comes dated by its day alone, without a place.
    const announced = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('March 14, 2025 12:17 PM', 'March 14, 2025')
      .replace(/(<p class="tb-status-detail">)[^<]*/, '$1Pre-Shipment Info Sent to USPS, USPS Awaiting Item')
      .replace(/(<p class="tb-location">)[^<]*/, '$1'), DELIVERED_NUMBER);
    expect(announced.events?.[0]).toEqual({ description: 'Pre-Shipment Info Sent to USPS, USPS Awaiting Item', stage: 'registered',
      local_time: '2025-03-14' });
    // A date that is no day keeps its text.
    expect(parseUSPSTrackingHtml(TIMELINE_PAGE.replace('March 14, 2025 12:17 PM', 'February 30, 2025'), DELIVERED_NUMBER).events?.[0])
      .toMatchObject({ raw_time: 'February 30, 2025' });
  });

  it('reads a clock time with seconds on the state\'s zone', () => {
    const result = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('March 14, 2025 12:17 PM', 'March 14, 2025 12:17:35 pm'), DELIVERED_NUMBER);
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', time: '2025-03-14T12:17:35-04:00' });
    expect(result.last_update).toBe('2025-03-14T12:17:35-04:00');
  });

  it('projects the delivered history with state-zone timestamps', () => {
    const result = parseUSPSTrackingHtml(DELIVERED_PAGE, DELIVERED_NUMBER);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered, In/At Mailbox, WASHINGTON, DC 20212. Signed for by JANE EXAMPLE',
      signed_by: 'JANE EXAMPLE',
      last_update: '2025-03-14T08:00:00-04:00',
      expected_delivery: null,
    });
    expect(result.events).toEqual([
      { time: '2025-03-14T08:00:00-04:00', location: 'WASHINGTON, DC 20212',
        description: 'Delivered, In/At Mailbox, WASHINGTON, DC 20212. Signed for by JANE EXAMPLE', stage: 'delivered' },
      { time: '2025-03-14T07:00:00-04:00', location: 'WASHINGTON, DC 20212', description: 'Out for Delivery', stage: 'out_for_delivery' },
      { time: '2025-03-13T18:15:00-04:00', location: 'WASHINGTON, DC 20212', description: 'Arrived at Post Office', stage: 'in_transit' },
      { time: '2025-03-12T09:30:00-04:00', location: 'LAUREL, MD 20707', description: 'Accepted at USPS Origin Facility', stage: 'accepted' },
    ]);
  });

  it('projects an in-transit parcel with its estimate', () => {
    const result = parseUSPSTrackingHtml(IN_TRANSIT_PAGE, IN_TRANSIT_NUMBER);
    expect(result).toMatchObject({
      status: 'in_transit',
      current_stage: 'in_transit',
      last_status_text: 'In Transit to Next Facility. Expected Delivery by Monday, March 17, 2025',
      last_update: '2025-03-15T23:20:00-05:00',
      expected_delivery: '2025-03-17',
    });
    expect(result.events).toHaveLength(3);
  });

  it('names the newest scan, not the origin post’s undated notice, as the status of incoming mail', () => {
    const step = (detail: string, date = '') => `<div class="tb-step"><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">NETHERLANDS</p><p class="tb-date">${date}</p></div>`;
    const page = (...steps: string[]) => '<html><head><title>USPS Tracking</title></head><body><div class="track-bar-container">'
      + '<span id="trackingNum">CW000000005NL</span><div class="latest-update-banner-wrapper"><div class="banner-header">Moving Through Network</div></div>'
      + '<div class="current-tracking-status-wrapper"><div class="tb-step current-step"><p class="tb-status">Moving Through Network</p>'
      + `<p class="tb-status-detail">Origin Post is Preparing Shipment</p></div>${steps.join('')}</div></div></body></html>`;
    const result = parseUSPSTrackingHtml(page(step('Processed Through Facility', 'October 21, 2026, 10:12 am'),
      step('Acceptance', 'October 19, 2026, 6:07 pm')), 'CW000000005NL');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Processed Through Facility' });
    expect(result.events?.map(({ description }) => description)).toEqual(['Processed Through Facility', 'Acceptance']);
    // Before USPS dates a scan, the notice is the item's data from the origin post.
    expect(parseUSPSTrackingHtml(page(), 'CW000000005NL')).toMatchObject({ last_status_text: 'Origin Post is Preparing Shipment', current_stage: 'registered' });
  });

  it('reads an item from abroad through customs, from the clearance to its delivery', () => {
    const scan = (detail: string, place: string, date: string) => `<div class="tb-step"><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">${place}</p><p class="tb-date">${date}</p></div>`;
    const steps = [
      scan('Delivered, In/At Mailbox', 'SAMPLE CITY, IL 60601', 'October 24, 2026, 1:12 pm'),
      scan('Out for Delivery', 'SAMPLE CITY, IL 60601', 'October 24, 2026, 7:40 am'),
      scan('Customs Clearance Processing Complete', 'ISC CHICAGO IL (USPS)', 'October 21, 2026, 4:05 pm'),
      scan('Customs Clearance', 'ISC CHICAGO IL (USPS)', 'October 20, 2026, 9:30 am'),
      scan('Processed Through Facility', 'ISC CHICAGO IL (USPS)', 'October 20, 2026, 9:12 am'),
      scan('Acceptance', 'NETHERLANDS', 'October 15, 2026, 6:07 pm'),
    ];
    const read = (banner: string, rows: string[]) => parseUSPSTrackingHtml('<html><head><title>USPS Tracking</title></head><body><div class="track-bar-container">'
      + `<span id="trackingNum">CW000000005NL</span><div class="latest-update-banner-wrapper"><div class="banner-header">${banner}</div></div>`
      + `<div class="current-tracking-status-wrapper">${rows.join('').replace('"tb-step"', '"tb-step current-step"')}</div></div></body></html>`, 'CW000000005NL');
    const held = read('In Transit', steps.slice(3));
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_status_text: 'Customs Clearance' });
    expect(held.events?.map(({ stage, location, time, local_time }) => [stage, location, time ?? local_time])).toEqual([
      ['customs', 'ISC CHICAGO IL (USPS)', '2026-10-20T09:30:00-05:00'],
      ['in_transit', 'ISC CHICAGO IL (USPS)', '2026-10-20T09:12:00-05:00'],
      ['accepted', 'NETHERLANDS', '2026-10-15T18:07:00'],
    ]);
    const delivered = read('Delivered', steps);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-10-24T13:12:00-05:00' });
    expect(delivered.events?.map(({ stage }) => stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'customs', 'in_transit', 'accepted']);
    // Charges the recipient has to pay hold it at customs.
    expect(read('Alert', [scan('Payment of charges - Item being held, addressee being notified', 'SAMPLE CITY, IL 60601', 'October 22, 2026, 10:12 am'), ...steps.slice(2)]))
      .toMatchObject({ current_stage: 'customs' });
  });

  it('keeps the stage of the scan before the redelivery reminder, a notice with no source of its own', () => {
    const step = (detail: string, date: string) => `<div class="tb-step"><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">EXAMPLE CITY, CA 90001</p><p class="tb-date">${date}</p></div>`;
    const page = '<html><head><title>USPS Tracking</title></head><body><div class="track-bar-container">'
      + '<span id="trackingNum">9400100000000000000000</span><div class="latest-update-banner-wrapper"><div class="banner-header">Delivery Attempt</div></div>'
      + '<div class="current-tracking-status-wrapper"><div class="tb-step current-step"><p class="tb-status">Delivery Attempt</p>'
      + '<p class="tb-status-detail">Reminder to Schedule Redelivery of your item</p><p class="tb-date">October 23, 2026</p></div>'
      + step('Notice Left (No Authorized Recipient Available)', 'October 21, 2026, 10:12 am')
      + step('Out for Delivery', 'October 21, 2026, 6:10 am') + '</div></div></body></html>';
    const result = parseUSPSTrackingHtml(page, '9400100000000000000000');
    expect(result.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Reminder to Schedule Redelivery of your item', 'failed_attempt', 'none'],
      ['Notice Left (No Authorized Recipient Available)', 'failed_attempt', undefined],
      ['Out for Delivery', 'out_for_delivery', undefined],
    ]);
    expect(result).toMatchObject({ current_stage: 'failed_attempt' });
    // Without the missed round among the scans, the reminder under that heading is what tells it.
    const unlisted = parseUSPSTrackingHtml(page.replace('Notice Left (No Authorized Recipient Available)', 'Arrived at Military Post Office'), '9400100000000000000000');
    expect(unlisted).toMatchObject({ current_stage: 'failed_attempt' });
    expect(unlisted.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'carrier_map'], ['in_transit', undefined], ['out_for_delivery', undefined]]);
  });

  it('reads a delivery office abroad holding the item as its arrival before a round, and as a wait for its recipient after a missed one', () => {
    const hold = 'Held at Delivery Depot/Delivery Office';
    const step = (detail: string, date: string, current = '') => `<div class="tb-step${current}"><p class="tb-status">Alert</p><p class="tb-status-detail">${detail}</p>`
      + `<p class="tb-location">NETHERLANDS</p><p class="tb-date">${date}</p></div>`;
    const page = (steps: string) => '<html><head><title>USPS Tracking</title></head><body><div class="track-bar-container">'
      + '<span id="trackingNum">CW000000005US</span><div class="latest-update-banner-wrapper"><div class="banner-header">Alert</div></div>'
      + `<div class="current-tracking-status-wrapper">${steps}</div></div></body></html>`;
    const before = parseUSPSTrackingHtml(page(step(hold, 'October 21, 2026, 8:09 am', ' current-step')
      + step('Arrival at Post Office', 'October 20, 2026, 6:31 pm')), 'CW000000005US');
    expect(before).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: hold });
    expect(before.events?.map(event => event.stage)).toEqual(['in_transit', 'in_transit']);
    const after = parseUSPSTrackingHtml(page(step(hold, 'October 22, 2026, 8:09 am', ' current-step')
      + step('Attempted Delivery Abroad', 'October 21, 2026, 11:20 am') + step('Out for Delivery', 'October 21, 2026, 8:30 am')
      + step(hold, 'October 21, 2026, 8:09 am')), 'CW000000005US');
    expect(after).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: hold });
    expect(after.events?.map(event => event.stage)).toEqual(['ready_for_pickup', 'failed_attempt', 'out_for_delivery', 'in_transit']);
  });

  it('takes no scan’s date for the estimate when the current step has no detail', () => {
    const page = '<html><head><title>USPS Tracking</title></head><body><div class="track-bar-container">'
      + '<span id="trackingNum">CW000000005NL</span><div class="latest-update-banner-wrapper"><div class="banner-header">Moving Through Network</div></div>'
      + '<div class="current-tracking-status-wrapper"><div class="tb-step current-step"><p class="tb-location">NETHERLANDS</p></div>'
      + '<div class="tb-step"><p class="tb-status-detail">Expected Delivery Date Updated</p><p class="tb-location">NETHERLANDS</p>'
      + '<p class="tb-date">October 21, 2026, 10:12 am</p></div></div></div></body></html>';
    expect(parseUSPSTrackingHtml(page, 'CW000000005NL').expected_delivery).toBeNull();
  });

  it('reads a label its mailer wrote on UTC, which its facility’s zone would date after the read', () => {
    const step = (detail: string) => '<div class="tb-step current-step"><p class="tb-status">Label Created</p>'
      + `<p class="tb-status-detail">${detail}</p><p class="tb-location">EXAMPLE CITY, CA 00000</p><p class="tb-date">November 3, 2026, 4:40 am</p></div>`;
    const page = (detail: string) => '<html><head><title>USPS Tracking</title></head><body><div class="track-bar-container">'
      + `<span id="trackingNum">${IN_TRANSIT_NUMBER}</span><div class="latest-update-banner-wrapper"><div class="banner-header">Label Created, not yet in system</div></div>`
      + `<div class="current-tracking-status-wrapper">${step(detail)}</div></div></body></html>`;
    const read = (detail: string, at: string) => parseUSPSTrackingHtml(page(detail), IN_TRANSIT_NUMBER, Date.parse(at));
    expect(read('Shipping Label Created, USPS Awaiting Item', '2026-11-03T05:00:00Z'))
      .toMatchObject({ current_stage: 'registered', last_update: '2026-11-03T04:40:00Z' });
    // Once the facility's zone no longer dates it ahead, nothing tells the two apart: it keeps that zone.
    expect(read('Shipping Label Created, USPS Awaiting Item', '2026-11-03T13:00:00Z').last_update).toBe('2026-11-03T04:40:00-08:00');
    // So is a merchant's notice that it received the order.
    expect(read('Merchant Order Receipt Notification', '2026-11-03T05:00:00Z'))
      .toMatchObject({ current_stage: 'registered', last_update: '2026-11-03T04:40:00Z' });
    // A label worded alone keeps its facility's clock too, once that no longer dates it ahead.
    expect(read('Shipping Label Created', '2026-11-03T13:00:00Z').last_update).toBe('2026-11-03T04:40:00-08:00');
    // Another row the facility's zone dates ahead stays on it, a planned scan the due filter holds back.
    expect(read('Arrived at USPS Regional Facility', '2026-11-03T05:00:00Z').last_update).toBe('2026-11-03T04:40:00-08:00');
    // So does a shipping partner's scan before USPS has the item, which is no label.
    expect(read('Departed Shipping Partner Facility, USPS Awaiting Item', '2026-11-03T05:00:00Z').last_update).toBe('2026-11-03T04:40:00-08:00');
  });

  it("reads a label of the service that writes at UTC-4 there, whatever facility the row names", () => {
    // 9200090416420000000005 is made up: a serial of zeros after that service's Mailer ID.
    const at = (number: string, description: string, place: string) => parseUSPSTrackingHtml(TIMELINE_PAGE.replaceAll(DELIVERED_NUMBER, number)
      .replace(/(<p class="tb-status-detail">)[^<]*/, `$1${description}`).replace('EXAMPLE CITY, NY 00000', place)
      .replace('March 14, 2025', 'December 14, 2025'), number, Date.parse('2026-01-02T00:00:00Z')).events?.[0]?.time;
    const label = 'Shipping Label Created, USPS Awaiting Item';
    for (const place of ['EXAMPLE CITY, CA 90001', 'EXAMPLE CITY, TX 75001', 'EXAMPLE CITY, NY 10001']) {
      expect(at('9200090416420000000005', label, place), place).toBe('2025-12-14T12:17:00-04:00');
    }
    // USPS's own scans of the parcel are on the place's clock, as is another mailer's label.
    expect(at('9200090416420000000005', 'Arrived at USPS Regional Facility', 'EXAMPLE CITY, CA 90001')).toBe('2025-12-14T12:17:00-08:00');
    expect(at(DELIVERED_NUMBER, label, 'EXAMPLE CITY, CA 90001')).toBe('2025-12-14T12:17:00-08:00');
    expect(uspsPartnerZone('420900019200090416420000000005', 'Shipping Label Created', [])).toBe('Etc/GMT+4');
  });

  it('reads the estimate banner, whose date parts sit apart, and not its tooltips as the verdict', () => {
    const result = parseUSPSTrackingHtml(ESTIMATE_PAGE, IN_TRANSIT_NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In Transit, Arriving On Time',
      expected_delivery: '2025-03-17' });
    expect(result.events).toHaveLength(3);
    // The step shown between scans keeps the day first expected in its banner: no day is read from it.
    expect(parseUSPSTrackingHtml(ESTIMATE_PAGE.replace('In Transit, Arriving On Time', 'In Transit to Next Facility'), IN_TRANSIT_NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'In Transit to Next Facility', expected_delivery: null });
    // A banner without an estimate gives none, and a delivered parcel keeps none.
    expect(parseUSPSTrackingHtml(ESTIMATE_PAGE.replace(/<div class="expected_delivery">[\s\S]*?<\/h2>\s*<\/div>/, ''), IN_TRANSIT_NUMBER).expected_delivery).toBeNull();
    const delivered = ESTIMATE_PAGE.replace('<p class="tb-status">On the Way</p>', '<p class="tb-status">Delivered</p>')
      .replace('In Transit, Arriving On Time', 'Delivered, In/At Mailbox');
    expect(parseUSPSTrackingHtml(delivered, IN_TRANSIT_NUMBER)).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
    // Nor does one that waits at the office or goes back, whatever day the banner keeps.
    for (const [detail, stage] of [['Available for Pickup', 'ready_for_pickup'], ['Return to Sender Processed', 'exception']] as const) {
      expect(parseUSPSTrackingHtml(ESTIMATE_PAGE.replace('In Transit, Arriving On Time', detail), IN_TRANSIT_NUMBER), detail)
        .toMatchObject({ current_stage: stage, expected_delivery: null });
    }
    // An impossible date is no estimate.
    expect(parseUSPSTrackingHtml(ESTIMATE_PAGE.replace(/(<strong class="date"><span class="eta_snip">\s*)17/, '$131')
      .replace(/(<span>\s*)March(\s*<\/span>)/, '$1February$2'), IN_TRANSIT_NUMBER).expected_delivery).toBeNull();
  });

  it('reads a banner written without spaces between its date parts, and its window', () => {
    const banner = (parts: string) => ESTIMATE_PAGE.replace(/<div class="expected_delivery">[\s\S]*?<\/h2>\s*<\/div>/,
      `<div class="expected_delivery"><h3>Expected Delivery by</h3><h2><em class="day">Monday</em><strong class="date">17</strong>${parts}</h2></div>`);
    expect(parseUSPSTrackingHtml(banner('<span class="month_year"><span>March</span><br>2025</span>'), IN_TRANSIT_NUMBER).expected_delivery)
      .toBe('2025-03-17');
    expect(parseUSPSTrackingHtml(banner('<span class="month_year"><span>March</span><br>2025</span><span>between<br>10:15am and 2:15pm</span>'),
      IN_TRANSIT_NUMBER).expected_delivery).toBe('2025-03-17 10:15–14:15');
  });

  it('reads the delivery window the out-for-delivery scan gives, on that scan\'s day', () => {
    const out = (detail: string, page = ESTIMATE_PAGE) => page.replace('<p class="tb-status">On the Way</p>', '<p class="tb-status">Out for Delivery</p>')
      .replace('<p class="tb-status-detail">In Transit, Arriving On Time</p>', `<p class="tb-status-detail">${detail}</p>`)
      .replace('<p class="tb-location"></p>', '<p class="tb-location">EXAMPLE CITY, CA 00000</p>')
      .replace('March 15, 2025 4:31 PM', 'March 17, 2025 6:10 AM');
    const withoutBanner = ESTIMATE_PAGE.replace(/<div class="expected_delivery">[\s\S]*?<\/h2>\s*<\/div>/, '');
    const window = 'Out for Delivery, Expected Delivery Between 1:15pm and 4:15pm';
    expect(parseUSPSTrackingHtml(out(window, withoutBanner), IN_TRANSIT_NUMBER))
      .toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2025-03-17 13:15–16:15' });
    // The banner's day without a window takes the round's window; a banner naming another day stands.
    expect(parseUSPSTrackingHtml(out(window), IN_TRANSIT_NUMBER).expected_delivery).toBe('2025-03-17 13:15–16:15');
    expect(parseUSPSTrackingHtml(out(window).replace(/(<strong class="date"><span class="eta_snip">\s*)17/, '$118'), IN_TRANSIT_NUMBER)
      .expected_delivery).toBe('2025-03-18');
    expect(parseUSPSTrackingHtml(out('Out for Delivery, Expected Delivery by 9:00pm', withoutBanner), IN_TRANSIT_NUMBER).expected_delivery)
      .toBe('2025-03-17');
    // A round that announces nothing gives no estimate.
    expect(parseUSPSTrackingHtml(out('Out for Delivery', withoutBanner), IN_TRANSIT_NUMBER).expected_delivery).toBeNull();
  });

  it('says where the item was left, and names a signatory only when the sentence does', () => {
    const left = parseUSPSTrackingHtml(TIMELINE_PAGE.replace('Delivered, Left with Individual. Signed for by JANE EXAMPLE', 'Delivered, Front Door/Porch'), DELIVERED_NUMBER);
    expect(left).toMatchObject({ last_status_text: 'Delivered, Front Door/Porch', events: [{ description: 'Delivered, Front Door/Porch', stage: 'delivered' }, {}, {}, {}, {}] });
    expect(left).not.toHaveProperty('signed_by');
  });

  it('produces every capability carrier.json declares', () => {
    expect(CAPABILITIES).toEqual(['history', 'location', 'eta']);
    const result = parseUSPSTrackingHtml(DELIVERED_PAGE, DELIVERED_NUMBER);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(parseUSPSTrackingHtml(IN_TRANSIT_PAGE, IN_TRANSIT_NUMBER).expected_delivery).toBeTruthy();
  });

  it('reports an unavailable number as unlocated and verifies the requested number', () => {
    const unavailable = DELIVERED_PAGE.replace(
      '<div class="banner-header">Delivered</div>',
      '<div class="banner-header">Tracking Not Available</div>');
    expect(parseUSPSTrackingHtml(unavailable, DELIVERED_NUMBER)).toMatchObject({
      status: 'unknown',
      events: [],
      last_status_text: 'USPS could not locate the shipment',
    });
    expect(() => parseUSPSTrackingHtml(DELIVERED_PAGE, IN_TRANSIT_NUMBER))
      .toThrow('USPS did not return the requested parcel');
    expect(() => parseUSPSTrackingHtml('<html><body>challenge shell</body></html>', DELIVERED_NUMBER))
      .toThrow('USPS challenged the browser tracking session');
  });
});

describe('USPS lookup steps', () => {
  function trawlReply(html: string, number = DELIVERED_NUMBER, capturedResponses: unknown[] = []) {
    return Response.json({
      tier: 3,
      statusCode: 200,
      url: uspsTrackingUrl(number),
      html,
      cookies: [],
      userAgent: 'Mozilla/5.0 (test browser)',
      capturedResponses,
    });
  }

  it('reports the missing browser service without any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch'));
    await expect(new USPSTracker({ trawl: null }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({
        name: 'ChallengeError',
        message: 'USPS challenged direct tracking; configure FLARESOLVERR_URL for browser fallback',
      });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('leaves the browser 45 seconds by default, so a lookup ends within a minute', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    await expect(new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER)).rejects.toThrow();
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ maxTimeout: 45_000 });
  });

  it('reads the page the browser rendered', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(DELIVERED_PAGE));
    const { recorder, records } = stepRecorder();

    const result = await new USPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL), recorder }).fetch(DELIVERED_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      tracking_source: 'rendered-page',
      tracking_url: uspsTrackingUrl(DELIVERED_NUMBER),
    });
    expect(result.events?.length ?? 0).toBeGreaterThan(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      url: `https://tools.usps.com/tracking/${DELIVERED_NUMBER}`,
      skipHttp: true,
      maxTier: 3,
      contentWaitForSelector: '#trackingNum',
    });
    expect(records).toEqual(['trawl:ok', 'lookup:trawl:ok']);
  });

  it('recovers one incomplete header-only page and retains the failed attempt', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(HEADER_ONLY_PAGE))
      .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
    const step = vi.fn();
    const lookup = vi.fn();
    const result = await new USPSTracker({ trawl: new TrawlClient(TRAWL_URL), recorder: { step, lookup } }).fetch(DELIVERED_NUMBER);
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(step).toHaveBeenNthCalledWith(1, expect.objectContaining({ step: 'trawl', attempt: 1,
      outcome: 'challenge', error: expect.objectContaining({ reason: 'incomplete_page' }) }));
    expect(step).toHaveBeenNthCalledWith(2, expect.objectContaining({ step: 'trawl', attempt: 2,
      outcome: 'ok', fallbackFrom: 'trawl', fallbackReason: 'challenge',
      fallbackError: expect.objectContaining({ reason: 'incomplete_page' }) }));
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ attempts: 2, outcome: 'ok' }));
  });

  it('stops after two incomplete pages without claiming the shipment is missing', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => trawlReply(HEADER_ONLY_PAGE));
    await expect(new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ kind: 'challenge', reason: 'incomplete_page' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reads once more after the tracking page head arrives without its body', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(HEAD_ONLY_PAGE))
      .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
    expect((await new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(() => parseUSPSTrackingHtml(HEAD_ONLY_PAGE.replace('</head>', '</head><body><p>Access denied</p></body>'), DELIVERED_NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'challenge', reason: undefined }));
  });

  it('reads up to twice more after the verification interstitial and stops after a third one', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE))
      .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
    const step = vi.fn();
    const result = await new USPSTracker({ trawl: new TrawlClient(TRAWL_URL), recorder: { step, lookup: vi.fn() } }).fetch(DELIVERED_NUMBER);
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(step).toHaveBeenNthCalledWith(2, expect.objectContaining({ step: 'trawl', outcome: 'ok',
      fallbackError: expect.objectContaining({ reason: 'interstitial_page' }) }));
    fetcher.mockReset().mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE)).mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE))
      .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
    expect((await new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockReset().mockImplementation(async () => trawlReply(INTERSTITIAL_PAGE));
    await expect(new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ kind: 'challenge', reason: 'interstitial_page' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('keeps a titled or worded page without the tracker an unrepeated challenge', () => {
    for (const page of [INTERSTITIAL_PAGE.replace('<title></title>', '<title>Access</title>'),
      INTERSTITIAL_PAGE.replace('</script>', '</script><p>Please wait</p>'), INTERSTITIAL_PAGE.replace(/<script>.*<\/script>/, '')]) {
      expect(() => parseUSPSTrackingHtml(page, DELIVERED_NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge', reason: undefined }));
    }
  });

  const outageReply = {
    url: uspsTrackingUrl(DELIVERED_NUMBER), status: 302, trackingNumberSubmitted: DELIVERED_NUMBER,
    headers: { location: 'https://www.usps.com/root/global/server_responses/anyapp_outage_apology.htm' },
    body: null, error: null, truncated: false, base64Encoded: false,
  };

  it('reads up to three times after bound outage redirects and ends as unavailability, not a missing parcel', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]));
    const { recorder, records } = stepRecorder();
    await expect(new USPSTracker({ trawl: ownTrawl(), recorder }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'maintenance_page' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(records).toEqual(['trawl:indeterminate', 'trawl:indeterminate', 'trawl:indeterminate', 'lookup:trawl:indeterminate']);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      captureResponses: [uspsTrackingUrl(DELIVERED_NUMBER)],
    });
  });

  it('reads on after an outage redirect until the history loads', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]))
      .mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE))
      .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
    const step = vi.fn();
    const result = await new USPSTracker({ trawl: ownTrawl(), recorder: { step, lookup: vi.fn() } }).fetch(DELIVERED_NUMBER);
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(step).toHaveBeenNthCalledWith(2, expect.objectContaining({ step: 'trawl', outcome: 'challenge',
      fallbackError: expect.objectContaining({ reason: 'maintenance_page' }) }));
  });

  it('pauses a browser service\'s reads after three redirects in a row, until a read after the pause loads', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]));
    const { recorder, records } = stepRecorder();
    const tracker = new USPSTracker({ trawl: ownTrawl(), recorder });
    const redirected = { kind: 'indeterminate', reason: 'maintenance_page', retryAfterMs: undefined };
    // Two redirects, then a third read that loads: the run starts again.
    fetcher.mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]))
      .mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]))
      .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
    expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledTimes(3);
    // The third redirect in a row ends its lookup, and the next lookup reads nothing:
    // it ends as the adapter's own pacing with the wait, not as a failure of USPS.
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject(redirected);
    expect(fetcher).toHaveBeenCalledTimes(6);
    records.length = 0;
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced',
      retryAfterMs: expect.any(Number) });
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(records).toEqual(['trawl:rate_limited', 'lookup:trawl:rate_limited']);
    // Another browser service is not paused.
    await expect(new USPSTracker({ trawl: ownTrawl() }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject(redirected);
    expect(fetcher).toHaveBeenCalledTimes(9);
    // After the pause one read is made, and a redirect pauses reads again at once.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1);
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject(redirected);
    expect(fetcher).toHaveBeenCalledTimes(10);
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 5 * 60_000 });
    expect(fetcher).toHaveBeenCalledTimes(10);
  });

  it('saves its pauses to the host\'s holds, without the service\'s address, and takes them up after a restart', async () => {
    const saved: AdapterHold[] = [];
    await keepAdapterHolds({ load: async () => [], save: async (hold) => { saved.push(hold); } });
    try {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]));
      const trawl = ownTrawl();
      await expect(new USPSTracker({ trawl }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      expect(saved).toEqual([{ key: `usps-outage/${serviceTag(trawl.endpoint.href)}`, until: expect.any(Number) }]);
      expect(JSON.stringify(saved)).not.toContain('internal');
      // A process that starts during a pause reads nothing until it ends. Another service stands in for the restarted one.
      const restarted = ownTrawl();
      await keepAdapterHolds({ load: async () => [{ key: `usps-outage/${serviceTag(restarted.endpoint.href)}`, until: Date.now() + 60_000 }],
        save: async () => undefined });
      await expect(new USPSTracker({ trawl: restarted }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited',
        reason: 'self_paced', retryAfterMs: expect.any(Number) });
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally {
      resetAdapterHolds();
    }
  });

  describe('private Chrome', () => {
    const ENDPOINT = 'ws://browser.internal:3001/' + 's'.repeat(40);
    const page = (html: string, redirected = false) => vi.fn(async () => ({ html, redirected }));

    it('reads through the private Chrome first and asks the browser service nothing', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
      const readBrowserPage = page(DELIVERED_PAGE);
      const { recorder, records } = stepRecorder();
      const result = await new USPSTracker({ trawl: ownTrawl(), browserEndpoint: ` ${ENDPOINT} `, readBrowserPage, recorder }).fetch(DELIVERED_NUMBER);
      expect(result).toMatchObject({ status: 'delivered', tracking_source: 'rendered-page', tracking_url: uspsTrackingUrl(DELIVERED_NUMBER) });
      expect(readBrowserPage).toHaveBeenCalledWith(expect.objectContaining({ endpoint: ENDPOINT, url: uspsTrackingUrl(DELIVERED_NUMBER), timeoutMs: 20_000 }));
      expect(records).toEqual(['browser:ok', 'lookup:browser:ok']);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it('needs no browser service, and then has the whole lookup', async () => {
      const readBrowserPage = page(DELIVERED_PAGE);
      await expect(new USPSTracker({ trawl: null, browserEndpoint: ENDPOINT, readBrowserPage }).fetch(DELIVERED_NUMBER))
        .resolves.toMatchObject({ status: 'delivered' });
      expect(readBrowserPage).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 45_000 }));
    });

    it('asks the browser service after a wrapper, an outage redirect, an unavailable Chrome or its share running out', async () => {
      for (const readBrowserPage of [page(INTERSTITIAL_PAGE), page('', true),
        vi.fn(async () => { throw new TransportError('USPS', 'USPS browser read failed'); }),
        vi.fn(async () => { throw new BudgetExceededError('USPS', 20_000); })]) {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(DELIVERED_PAGE));
        const { recorder, records } = stepRecorder();
        await expect(new USPSTracker({ trawl: ownTrawl(), browserEndpoint: ENDPOINT, readBrowserPage, recorder }).fetch(DELIVERED_NUMBER))
          .resolves.toMatchObject({ status: 'delivered' });
        expect(records.slice(1)).toEqual(['trawl:ok', 'lookup:trawl:ok']);
        vi.restoreAllMocks();
      }
    });

    it('ends on a page of another parcel, which the browser service would not correct', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
      await expect(new USPSTracker({ trawl: ownTrawl(), browserEndpoint: ENDPOINT, readBrowserPage: page(DELIVERED_PAGE) }).fetch(IN_TRANSIT_NUMBER))
        .rejects.toMatchObject({ name: 'SchemaError' });
      expect(fetcher).not.toHaveBeenCalled();
    });

    it('reads the browser service once after an outage redirect in the private Chrome when that read fails for good', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(trawlReply(DELIVERED_PAGE, IN_TRANSIT_NUMBER));
      const { recorder, records } = stepRecorder();
      await expect(new USPSTracker({ trawl: ownTrawl(), browserEndpoint: ENDPOINT, readBrowserPage: page('', true), recorder }).fetch(IN_TRANSIT_NUMBER))
        .rejects.toMatchObject({ name: 'SchemaError' });
      expect(records).toEqual(['browser:indeterminate', 'trawl:schema', 'lookup:trawl:schema']);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    describe('while USPS refuses it', () => {
      let chromes = 0;
      const ownEndpoint = () => `ws://chrome-${++chromes}.internal:3001/` + 's'.repeat(40);
      function routes(): { recorder: StepRecorder; records: string[] } {
        const records: string[] = [];
        return { records, recorder: { step: (record) => records.push(`${record.step}:${record.outcome}:${record.networkRoute ?? '-'}`),
          lookup: (record) => records.push(`lookup:${record.finalStep}:${record.outcome}`) } };
      }
      async function refuse(tracker: () => USPSTracker, times: number): Promise<void> {
        for (let lookup = 0; lookup < times; lookup += 1) {
          vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(DELIVERED_PAGE));
          await expect(tracker().fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
        }
      }

      it('reads through the browser service first after two wrappers within fifteen minutes, and through the Chrome when the service fails', async () => {
        const trawl = ownTrawl();
        const endpoint = ownEndpoint();
        const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
        const tracker = (recorder?: StepRecorder) => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage, recorder });
        await refuse(tracker, 2);
        expect(readBrowserPage).toHaveBeenCalledTimes(2);

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(DELIVERED_PAGE));
        let { recorder, records } = routes();
        await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
        expect(records).toEqual(['trawl:ok:default', 'lookup:trawl:ok']);
        expect(readBrowserPage).toHaveBeenCalledTimes(2);

        // The service holding no session USPS let through: the Chrome still reads, and its page ends the rest.
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('no session', { status: 500 }));
        readBrowserPage.mockResolvedValueOnce({ html: DELIVERED_PAGE, redirected: false });
        ({ recorder, records } = routes());
        await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
        expect(records.slice(1)).toEqual(['browser:ok:-', 'lookup:browser:ok']);
        expect(records[0]).toMatch(/^trawl:\w+:default$/);

        readBrowserPage.mockResolvedValueOnce({ html: DELIVERED_PAGE, redirected: false });
        ({ recorder, records } = routes());
        await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
        expect(records).toEqual(['browser:ok:-', 'lookup:browser:ok']);
      });

      it('reads through the resting Chrome one lookup the service failed every five minutes, and ends the others with the service\'s failure', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          const trawl = ownTrawl();
          const endpoint = ownEndpoint();
          const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          const tracker = (recorder?: StepRecorder) => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage, recorder });
          await refuse(tracker, 2);
          const failed = async () => {
            vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('no session', { status: 500 }));
            const { recorder, records } = routes();
            await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).rejects.toBeDefined();
            vi.restoreAllMocks();
            return records;
          };
          expect(await failed()).toEqual(['trawl:indeterminate:default', 'browser:challenge:-', 'trawl:indeterminate:default',
            'lookup:trawl:indeterminate']);
          expect(readBrowserPage).toHaveBeenCalledTimes(3);
          expect(await failed()).toEqual(['trawl:indeterminate:default', 'lookup:trawl:indeterminate']);
          // A paused service ends the lookup as the adapter's own pacing, at once.
          await keepAdapterHolds({ load: async () => [{ key: `usps-outage/${serviceTag(trawl.endpoint.href)}`, until: Date.now() + 60_000 }],
            save: async () => undefined });
          try {
            const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
            await expect(tracker().fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
            expect(fetcher).not.toHaveBeenCalled();
            vi.restoreAllMocks();
          } finally {
            resetAdapterHolds();
          }
          vi.setSystemTime(Date.now() + 5 * 60_000 - 1_000);
          await failed();
          expect(readBrowserPage).toHaveBeenCalledTimes(3);
          vi.setSystemTime(Date.now() + 1_000);
          expect(await failed()).toContain('browser:challenge:-');
          expect(readBrowserPage).toHaveBeenCalledTimes(4);
        } finally {
          vi.useRealTimers();
        }
      });

      it.each([500, 503])('reads through the resting Chrome one lookup a minute while the service has no session ready (HTTP %i)', async (status) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          const trawl = ownTrawl();
          const endpoint = ownEndpoint();
          const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          const tracker = (recorder?: StepRecorder) => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage, recorder });
          await refuse(tracker, 2);
          const lookup = async (reply: () => Response) => {
            vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply());
            const { recorder, records } = routes();
            await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).rejects.toBeDefined();
            vi.restoreAllMocks();
            return records;
          };
          const unready = () => lookup(() => Response.json({ error: 'No USPS browser session is ready' }, { status }));
          const refused = () => lookup(() => Response.json({ error: 'Max tier reached without success' }, { status: 500 }));
          expect(await unready()).toContain('browser:challenge:-');
          expect(readBrowserPage).toHaveBeenCalledTimes(3);
          vi.setSystemTime(Date.now() + 59_000);
          expect(await unready()).not.toContain('browser:challenge:-');
          vi.setSystemTime(Date.now() + 1_000);
          expect(await unready()).toContain('browser:challenge:-');
          expect(readBrowserPage).toHaveBeenCalledTimes(4);
          // A lookup the service did read still waits five minutes from the last resting read.
          vi.setSystemTime(Date.now() + 2 * 60_000);
          expect(await refused()).not.toContain('browser:challenge:-');
          expect(readBrowserPage).toHaveBeenCalledTimes(4);
        } finally {
          vi.useRealTimers();
        }
      });

      it('reads a redirected lookup again through the service before the resting Chrome, with three reads there at most', async () => {
        const trawl = ownTrawl();
        const endpoint = ownEndpoint();
        const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
        const tracker = (recorder?: StepRecorder) => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage, recorder });
        await refuse(tracker, 2);
        const redirected = () => trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]);
        const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(redirected()).mockResolvedValueOnce(trawlReply(DELIVERED_PAGE));
        let { recorder, records } = routes();
        await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
        expect(records).toEqual(['trawl:indeterminate:default', 'trawl:ok:default', 'lookup:trawl:ok']);
        expect(readBrowserPage).toHaveBeenCalledTimes(2);

        // Redirected again, the lookup reads through the Chrome, then once more through the service.
        fetcher.mockResolvedValueOnce(redirected()).mockResolvedValueOnce(redirected()).mockResolvedValueOnce(trawlReply(DELIVERED_PAGE));
        ({ recorder, records } = routes());
        await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
        expect(records).toEqual(['trawl:indeterminate:default', 'trawl:indeterminate:default', 'browser:challenge:-',
          'trawl:ok:default', 'lookup:trawl:ok']);
        expect(readBrowserPage).toHaveBeenCalledTimes(3);

        // The Chrome has read within five minutes: the service's three reads are the whole lookup.
        fetcher.mockReset().mockImplementation(async () => redirected());
        ({ recorder, records } = routes());
        await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
        expect(records.filter(record => record.startsWith('trawl:'))).toHaveLength(3);
        expect(fetcher).toHaveBeenCalledTimes(3);
        expect(readBrowserPage).toHaveBeenCalledTimes(3);
      });

      it('rests the Chrome when it refuses one read in three, and not for wrappers further apart', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          const trawl = ownTrawl();
          const endpoint = ownEndpoint();
          const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          const tracker = () => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage });
          await refuse(tracker, 1);
          vi.setSystemTime(Date.now() + 15 * 60_000);
          await refuse(tracker, 1);
          expect(readBrowserPage).toHaveBeenCalledTimes(2);
          // Pages loaded between two wrappers leave the second one to start the rest.
          for (let loaded = 0; loaded < 2; loaded += 1) {
            readBrowserPage.mockResolvedValueOnce({ html: DELIVERED_PAGE, redirected: false });
            await expect(tracker().fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
          }
          vi.setSystemTime(Date.now() + 10 * 60_000);
          await refuse(tracker, 2);
          expect(readBrowserPage).toHaveBeenCalledTimes(5);
        } finally {
          vi.useRealTimers();
        }
      });

      it('doubles the rest up to an hour while the Chrome keeps refusing the lookups the service failed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          const trawl = ownTrawl();
          const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          const endpoint = ownEndpoint();
          const tracker = () => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage });
          const failed = async () => {
            vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('no session', { status: 500 }));
            await expect(tracker().fetch(DELIVERED_NUMBER)).rejects.toBeDefined();
            vi.restoreAllMocks();
          };
          await refuse(tracker, 2);
          let reads = 2;
          for (const restMinutes of [15, 30, 60, 60]) {
            // The rest's own read, then none until five minutes later or the rest's end.
            vi.setSystemTime(Date.now() + restMinutes * 60_000 - 1_000);
            await failed();
            expect(readBrowserPage).toHaveBeenCalledTimes(reads += 1);
            await failed();
            expect(readBrowserPage).toHaveBeenCalledTimes(reads);
            vi.setSystemTime(Date.now() + 1_001);
            await failed();
            expect(readBrowserPage).toHaveBeenCalledTimes(reads += 1);
          }
          // Once a rest has been over for fifteen minutes, a single wrapper starts none, and the next
          // one starts a rest of fifteen minutes again.
          vi.setSystemTime(Date.now() + 75 * 60_000 + 1);
          await failed();
          await failed();
          expect(readBrowserPage).toHaveBeenCalledTimes(reads += 2);
          await failed();
          expect(readBrowserPage).toHaveBeenCalledTimes(reads);
          vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
          await failed();
          await failed();
          expect(readBrowserPage).toHaveBeenCalledTimes(reads + 1);
        } finally {
          vi.useRealTimers();
        }
      });

      it('keeps the service first after the rest, until the Chrome loads a page the service failed to', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          const trawl = ownTrawl();
          const endpoint = ownEndpoint();
          const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          const tracker = (recorder?: StepRecorder) => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage, recorder });
          await refuse(tracker, 2);
          for (const minutes of [16, 24 * 60]) {
            vi.setSystemTime(Date.now() + minutes * 60_000);
            await refuse(tracker, 2);
          }
          expect(readBrowserPage).toHaveBeenCalledTimes(2);
          readBrowserPage.mockResolvedValue({ html: DELIVERED_PAGE, redirected: false });
          vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('no session', { status: 500 }));
          for (const expected of [['trawl:indeterminate:default', 'browser:ok:-', 'lookup:browser:ok'], ['browser:ok:-', 'lookup:browser:ok']]) {
            const { recorder, records } = routes();
            await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
            expect(records).toEqual(expected);
          }
        } finally {
          vi.useRealTimers();
        }
      });

      it('counts neither a partial page nor an outage redirect', async () => {
        const trawl = ownTrawl();
        const endpoint = ownEndpoint();
        const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
        const tracker = () => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage });
        await refuse(tracker, 1);
        for (const reply of [{ html: HEADER_ONLY_PAGE, redirected: false }, { html: '', redirected: true }]) {
          readBrowserPage.mockResolvedValueOnce(reply);
          await refuse(tracker, 1);
        }
        await refuse(tracker, 1);
        expect(readBrowserPage).toHaveBeenCalledTimes(4);
        await refuse(tracker, 1);
        expect(readBrowserPage).toHaveBeenCalledTimes(4);
      });

      it('saves the rest to the host\'s holds, without the Chrome\'s address, and takes it up after a restart', async () => {
        const saved: AdapterHold[] = [];
        await keepAdapterHolds({ load: async () => [], save: async (hold) => { saved.push(hold); } });
        try {
          const trawl = ownTrawl();
          const endpoint = ownEndpoint();
          const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          await refuse(() => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage }), 2);
          const key = `usps-chrome/${serviceTag(endpoint)}`;
          expect(saved).toHaveLength(2);
          expect(saved[1]).toEqual({ key, until: expect.any(Number),
            value: { refusals: [expect.any(Number), expect.any(Number)], restingUntil: expect.any(Number), restMs: 15 * 60_000 } });
          const rest = saved[1]!.value as { restingUntil: number };
          expect(saved[1]!.until).toBe(rest.restingUntil + 24 * 60 * 60_000);
          expect(JSON.stringify(saved)).not.toContain('internal');

          // A process that starts during a rest or after it reads through the service first; one that kept a
          // single recent wrapper rests the Chrome after the next one. Other Chromes stand in for the restarted one.
          const resting = ownEndpoint();
          const rested = ownEndpoint();
          const refused = ownEndpoint();
          await keepAdapterHolds({ load: async () => [
            { key: `usps-chrome/${serviceTag(resting)}`, until: Date.now() + 20 * 60_000,
              value: { refusals: [Date.now() - 60_000], restingUntil: Date.now() + 5 * 60_000, restMs: 30 * 60_000 } },
            { key: `usps-chrome/${serviceTag(rested)}`, until: Date.now() + 60 * 60_000,
              value: { refusals: [], restingUntil: Date.now() - 23 * 60 * 60_000, restMs: 15 * 60_000 } },
            { key: `usps-chrome/${serviceTag(refused)}`, until: Date.now() + 10 * 60_000,
              value: { refusals: [Date.now() - 5 * 60_000], restingUntil: 0, restMs: 15 * 60_000 } },
          ], save: async () => undefined });
          const restingPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          await refuse(() => new USPSTracker({ trawl, browserEndpoint: resting, readBrowserPage: restingPage }), 1);
          await refuse(() => new USPSTracker({ trawl, browserEndpoint: rested, readBrowserPage: restingPage }), 1);
          expect(restingPage).not.toHaveBeenCalled();
          const refusedPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
          await refuse(() => new USPSTracker({ trawl, browserEndpoint: refused, readBrowserPage: refusedPage }), 2);
          expect(refusedPage).toHaveBeenCalledTimes(1);
        } finally {
          resetAdapterHolds();
        }
      });
      it('reads through the Chrome while the browser service\'s reads are paused', async () => {
        const trawl = ownTrawl();
        const endpoint = ownEndpoint();
        const readBrowserPage = vi.fn(async () => ({ html: INTERSTITIAL_PAGE, redirected: false }));
        const tracker = (recorder?: StepRecorder) => new USPSTracker({ trawl, browserEndpoint: endpoint, readBrowserPage, recorder });
        await refuse(tracker, 2);
        await keepAdapterHolds({ load: async () => [{ key: `usps-outage/${serviceTag(trawl.endpoint.href)}`, until: Date.now() + 60_000 }],
          save: async () => undefined });
        try {
          const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
          fetcher.mockClear();
          readBrowserPage.mockResolvedValueOnce({ html: DELIVERED_PAGE, redirected: false });
          const { recorder, records } = routes();
          await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
          expect(records).toEqual(['trawl:rate_limited:-', 'browser:ok:-', 'lookup:browser:ok']);
          expect(fetcher).not.toHaveBeenCalled();
        } finally {
          resetAdapterHolds();
        }
      });
    });

    it('takes the endpoint from USPS_BROWSER_WS_ENDPOINT', () => {
      expect(adapter({ env: { USPS_BROWSER_WS_ENDPOINT: ENDPOINT }, fetcher: globalThis.fetch, trawl: null, recorder: NOOP_RECORDER } as never))
        .toMatchObject({ steps: ['browser', 'trawl'] });
    });
  });

  describe('fallback proxy', () => {
    const PROXY = 'http://relay.internal:3128';
    function routeRecorder(): { recorder: StepRecorder; records: string[] } {
      const records: string[] = [];
      return {
        records,
        recorder: {
          step: (record) => records.push(`${record.step}:${record.outcome}:${record.networkRoute ?? 'none'}`),
          lookup: (record) => records.push(`lookup:${record.outcome}`),
        },
      };
    }
    const proxies = (fetcher: { mock: { calls: unknown[][] } }) => fetcher.mock.calls
      .map(call => (JSON.parse(String((call[1] as RequestInit).body)) as { proxy?: string }).proxy ?? 'own');
    const redirected = () => trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [outageReply]);

    it('reads through the proxy only while the service\'s own route is paused, and records each read\'s route', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const { recorder, records } = routeRecorder();
      const step = vi.fn<StepRecorder['step']>(record => recorder.step(record));
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: ` ${PROXY} `, fallbackDailyBytes: Infinity, recorder: { ...recorder, step } });
      // Redirects on the service's own route are read there until the third in a row pauses it; the lookup
      // that met the outage page is not read again through the proxy.
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'maintenance_page' });
      expect(records).toEqual(['trawl:indeterminate:default', 'trawl:indeterminate:default',
        'trawl:indeterminate:default', 'lookup:indeterminate']);
      // While the pause lasts, other lookups read through the proxy from the start.
      records.length = 0;
      fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(records).toEqual(['trawl:ok:residential', 'lookup:ok']);
      expect(step.mock.calls.at(-1)![0]).toMatchObject({ networkAttempt: 'initial', historyAvailable: true });
      expect(proxies(fetcher)).toEqual(['own', 'own', 'own', PROXY]);
      // After the pause the own route is asked first, and a redirect pauses it again at once.
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60_000 + 1);
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      expect(records).toEqual(['trawl:indeterminate:default', 'lookup:indeterminate']);
      fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      // Once the own route loads a page, the spell is over and the proxy is left alone.
      vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000 + 2);
      fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE)).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(proxies(fetcher).slice(4)).toEqual(['own', PROXY, 'own', 'own']);
    });

    it('reads nothing more in a lookup whose redirect pauses the own route', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, fallbackDailyBytes: Infinity, recorder });
      // A lookup that ends on the interstitial after a redirect leaves the run at one redirect.
      fetcher.mockImplementationOnce(async () => redirected())
        .mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE)).mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE));
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'interstitial_page' });
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      expect(records).toEqual(['trawl:indeterminate:default', 'trawl:indeterminate:default', 'lookup:indeterminate']);
      expect(proxies(fetcher)).toEqual(['own', 'own', 'own', 'own', 'own']);
    });

    it('rests the proxy for the rest of the own pause once USPS redirects a read through it', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, fallbackDailyBytes: Infinity, recorder });
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      // The next lookup reads through the proxy, and its redirect is read no further.
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page', retryAfterMs: undefined });
      expect(records).toEqual(['trawl:indeterminate:residential', 'lookup:indeterminate']);
      expect(proxies(fetcher)).toEqual(['own', 'own', 'own', PROXY]);
      // Both routes now wait for the own route's pause to end: no read, and that wait.
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced',
        retryAfterMs: expect.any(Number) });
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(records).toEqual(['trawl:rate_limited:none', 'lookup:rate_limited']);
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1);
      fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(proxies(fetcher)).toEqual(['own', 'own', 'own', PROXY, 'own']);
    });

    it('reads a lookup again through the proxy when the service has no session ready on its own address', async () => {
      const unready = () => Response.json({ error: 'No USPS browser session is ready' }, { status: 503 });
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => unready());
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, fallbackDailyBytes: Infinity, recorder });
      fetcher.mockImplementationOnce(async () => unready()).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(records).toEqual(['trawl:transport:default', 'trawl:ok:residential', 'lookup:ok']);
      // For five minutes lookups read through the proxy from the start, and its own unready answer ends the lookup.
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'transport', reason: 'no_session_ready' });
      expect(records).toEqual(['trawl:transport:residential', 'lookup:transport']);
      expect(proxies(fetcher)).toEqual(['own', PROXY, PROXY]);
      // Then the own route is asked again, and loads.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000 + 1);
      fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(proxies(fetcher)).toEqual(['own', PROXY, PROXY, 'own']);
    });

    it('reads no lookup again without a proxy, and rests the proxy once USPS redirects a read through it', async () => {
      const unready = () => Response.json({ error: 'No USPS browser session is ready' }, { status: 503 });
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => unready());
      await expect(new USPSTracker({ trawl: ownTrawl() }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'transport', reason: 'no_session_ready', cause: { status: 503 } });
      expect(proxies(fetcher)).toEqual(['own']);
      fetcher.mockClear();
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, fallbackDailyBytes: Infinity, recorder });
      fetcher.mockImplementationOnce(async () => unready()).mockImplementationOnce(async () => redirected());
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'maintenance_page' });
      expect(records).toEqual(['trawl:transport:default', 'trawl:indeterminate:residential', 'lookup:indeterminate']);
      // Both routes then wait for the own pause to end.
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
      expect(records).toEqual(['trawl:rate_limited:none', 'lookup:rate_limited']);
      expect(proxies(fetcher)).toEqual(['own', PROXY]);
    });

    it('keeps the proxy\'s challenges to the existing retries', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, fallbackDailyBytes: Infinity });
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      fetcher.mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE)).mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE))
        .mockResolvedValueOnce(trawlReply(INTERSTITIAL_PAGE));
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'interstitial_page' });
      expect(proxies(fetcher)).toEqual(['own', 'own', 'own', PROXY, PROXY, PROXY]);
    });

    it('reads through the datacenter proxy first, and through the fallback one once the datacenter one has no session', async () => {
      const DATACENTER = 'http://datacenter.internal:3128';
      const unready = () => Response.json({ error: 'No USPS browser session is ready' }, { status: 503 });
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => unready());
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, datacenterProxy: DATACENTER, recorder });
      fetcher.mockImplementationOnce(async () => unready()).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(records).toEqual(['trawl:transport:default', 'trawl:ok:datacenter', 'lookup:ok']);
      // The datacenter proxy with no session either rests, and the lookup reads through the fallback one.
      records.length = 0;
      fetcher.mockImplementationOnce(async () => unready()).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(records).toEqual(['trawl:transport:datacenter', 'trawl:ok:residential', 'lookup:ok']);
      expect(proxies(fetcher)).toEqual(['own', DATACENTER, DATACENTER, PROXY]);
    });

    it('reads a redirected lookup again through the datacenter proxy, and pauses it after three redirects in a row', async () => {
      const DATACENTER = 'http://datacenter.internal:3128';
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), datacenterProxy: DATACENTER, recorder });
      // A redirect on the own route is read again through the datacenter proxy, which loads.
      fetcher.mockImplementationOnce(async () => redirected()).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(records).toEqual(['trawl:indeterminate:default', 'trawl:ok:datacenter', 'lookup:ok']);
      // A redirect through the datacenter proxy is read again there.
      records.length = 0;
      fetcher.mockImplementationOnce(async () => redirected()).mockImplementationOnce(async () => redirected())
        .mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(records).toEqual(['trawl:indeterminate:default', 'trawl:indeterminate:datacenter', 'trawl:ok:datacenter', 'lookup:ok']);
      // The own route's third redirect in a row pauses it; the lookup goes on through the datacenter proxy.
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      // Its third pauses it too, and nothing reads the lookup again.
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      expect(records).toEqual(['trawl:indeterminate:datacenter', 'lookup:indeterminate']);
      // With no fallback proxy the next lookup waits.
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
      expect(records).toEqual(['trawl:rate_limited:none', 'lookup:rate_limited']);
      expect(proxies(fetcher)).toEqual(['own', DATACENTER, 'own', DATACENTER, DATACENTER, 'own', DATACENTER, DATACENTER, DATACENTER]);
    });

    it('reads a redirected lookup again on the own route while the datacenter proxy is paused, and never through the fallback one', async () => {
      const DATACENTER = 'http://datacenter.internal:3128';
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, datacenterProxy: DATACENTER, fallbackDailyBytes: Infinity });
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      // The datacenter proxy's third redirect in a row pauses it, and the lookup is read on the own route.
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      expect(proxies(fetcher)).toEqual(['own', DATACENTER, DATACENTER, 'own', DATACENTER, 'own']);
      // With both paused, a lookup that was not redirected reads through the fallback proxy.
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'maintenance_page' });
      expect(proxies(fetcher).slice(6)).toEqual([PROXY]);
    });

    it('rests the datacenter proxy a minute when the service has no session ready there, and the fallback one until the own pause ends', async () => {
      const DATACENTER = 'http://datacenter.internal:3128';
      const unready = () => Response.json({ error: 'No USPS browser session is ready' }, { status: 503 });
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => unready());
      const { recorder, records } = routeRecorder();
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, datacenterProxy: DATACENTER,
        fallbackDailyBytes: Infinity, recorder });
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'transport', reason: 'no_session_ready' });
      expect(records).toEqual(['trawl:transport:default', 'trawl:transport:datacenter', 'trawl:transport:residential', 'lookup:transport']);
      // The paced lookup gives the datacenter proxy's wait, not the own route's.
      records.length = 0;
      const paced = await tracker.fetch(DELIVERED_NUMBER).catch((error: unknown) => error);
      expect(paced).toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
      expect((paced as { retryAfterMs: number }).retryAfterMs).toBeLessThanOrEqual(60_000);
      expect(records).toEqual(['trawl:rate_limited:none', 'lookup:rate_limited']);
      // A minute on the service has prepared its next datacenter session, while the own pause lasts.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000 + 1);
      fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(proxies(fetcher)).toEqual(['own', DATACENTER, PROXY, DATACENTER]);
    });

    it('keeps the fallback proxy to its daily share, and waits past it', async () => {
      const unready = () => Response.json({ error: 'No USPS browser session is ready' }, { status: 503 });
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => unready());
      const { recorder, records } = routeRecorder();
      // 16 MB a day holds at most a quarter, one 4 MB read.
      const tracker = new USPSTracker({ trawl: ownTrawl(), fallbackProxy: PROXY, fallbackDailyBytes: 16_000_000, recorder });
      fetcher.mockImplementationOnce(async () => unready()).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      records.length = 0;
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
      expect(records).toEqual(['trawl:rate_limited:none', 'lookup:rate_limited']);
      expect(proxies(fetcher)).toEqual(['own', PROXY]);
      // A quarter of a day refills one read.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 3_600_000);
      fetcher.mockImplementationOnce(async () => unready()).mockResolvedValueOnce(trawlReply(TIMELINE_PAGE));
      expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
      expect(proxies(fetcher)).toEqual(['own', PROXY, 'own', PROXY]);
    });

    it('takes the proxy from USPS_FALLBACK_PROXY_URL and refuses one that is not an HTTP(S) origin', async () => {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const trawl = ownTrawl();
      const usps = adapter({ trawl, recorder: NOOP_RECORDER, browserExecutablePath: null,
        env: { USPS_FALLBACK_PROXY_URL: PROXY } });
      for (let lookup = 0; lookup < 2; lookup++) {
        await expect(usps.track({ number: DELIVERED_NUMBER }, {})).rejects.toMatchObject({ reason: 'maintenance_page' });
      }
      expect(proxies(fetcher)).toEqual(['own', 'own', 'own', PROXY]);
      expect(() => new USPSTracker({ fallbackProxy: 'relay.internal:3128' })).toThrow(TypeError);
      expect(() => new USPSTracker({ fallbackProxy: `${PROXY}/path` })).toThrow(TypeError);
      expect(() => new USPSTracker({ fallbackProxy: '  ' })).not.toThrow();
      expect(() => new USPSTracker({ datacenterProxy: 'datacenter.internal:3128' })).toThrow(TypeError);
    });

    it('takes the datacenter proxy from USPS_DATACENTER_PROXY_URL and the share from USPS_FALLBACK_PROXY_DAILY_BYTES', async () => {
      const DATACENTER = 'http://datacenter.internal:3128';
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => redirected());
      const usps = adapter({ trawl: ownTrawl(), recorder: NOOP_RECORDER, browserExecutablePath: null,
        env: { USPS_FALLBACK_PROXY_URL: PROXY, USPS_DATACENTER_PROXY_URL: DATACENTER, USPS_FALLBACK_PROXY_DAILY_BYTES: '1' } });
      for (let lookup = 0; lookup < 5; lookup++) {
        await expect(usps.track({ number: DELIVERED_NUMBER }, {})).rejects.toMatchObject({ kind: lookup < 3 ? 'indeterminate' : 'rate_limited' });
      }
      // Redirected lookups read again through the datacenter proxy until its third redirect in a row, then on
      // the own route until its third; then the fallback one's first read. A share of 1 byte a day refills no other.
      expect(proxies(fetcher)).toEqual(['own', DATACENTER, DATACENTER, 'own', DATACENTER, 'own', PROXY]);
    });
  });

  it.each([
    { url: uspsTrackingUrl(IN_TRANSIT_NUMBER) }, { trackingNumberSubmitted: IN_TRANSIT_NUMBER },
    { trackingNumberSubmitted: undefined }, { status: 200 }, { headers: { location: 'https://example.com/outage' } },
    { truncated: true }, { error: 'capture failed' }, { base64Encoded: true },
  ])('does not infer an outage from unrelated or incomplete evidence: %j', async changed => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      trawlReply(INTERSTITIAL_PAGE, DELIVERED_NUMBER, [{ ...outageReply, ...changed }]));
    await expect(new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ kind: 'challenge', reason: 'interstitial_page' });
  });

  it('keeps matching full history despite an earlier outage and still rejects a wrong identity', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(TIMELINE_PAGE, DELIVERED_NUMBER, [outageReply]));
    const tracker = new USPSTracker({ trawl: ownTrawl() });
    expect((await tracker.fetch(DELIVERED_NUMBER)).events).toHaveLength(5);
    fetcher.mockResolvedValueOnce(trawlReply(TIMELINE_PAGE.replaceAll(DELIVERED_NUMBER, IN_TRANSIT_NUMBER),
      DELIVERED_NUMBER, [outageReply]));
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('does not repeat a challenge shell, wrong identity or rate limit', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(trawlReply('<html>Browser challenge</html>'));
    const tracker = new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) });
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockClear().mockResolvedValue(trawlReply(IN_TRANSIT_PAGE));
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockClear().mockImplementation(async () => new Response('Rate limited', { status: 429 }));
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stops recovery when the caller cancels', async () => {
    const controller = new AbortController();
    const reason = new Error('Cancelled');
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      controller.abort(reason);
      return trawlReply(HEADER_ONLY_PAGE);
    });
    await expect(new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER, { signal: controller.signal }))
      .rejects.toBe(reason);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retrieves incoming international mail under its original number and verifies the response identity', async () => {
    const number = 'LZ123456785CN';
    const html = DELIVERED_PAGE.replaceAll(DELIVERED_NUMBER, number);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(trawlReply(html, number));
    const result = await new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(number);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).url).toBe(uspsTrackingUrl(number));
    expect(result).toMatchObject({ status: 'delivered', tracking_url: uspsTrackingUrl(number) });
    expect(result.events).toHaveLength(4);

    // A response for another country's identifier is not a verified handoff.
    fetcher.mockResolvedValueOnce(trawlReply(html.replaceAll(number, 'LZ123456785US'), number));
    await expect(new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(number))
      .rejects.toThrow('USPS did not return the requested parcel');
  });

  it('reports the package identifier of a typed routing barcode as the canonical number', async () => {
    // An invented package identifier behind the routing prefix and a made-up ZIP code.
    const pic = '9210090000000012345679';
    const html = DELIVERED_PAGE.replaceAll(DELIVERED_NUMBER, pic);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => trawlReply(html, pic));
    const tracker = new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) });
    const result = await tracker.fetch(`420 00000 ${pic}`);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).url).toBe(uspsTrackingUrl(pic));
    expect(result).toMatchObject({ status: 'delivered', canonical_tracking_number: pic, tracking_url: uspsTrackingUrl(pic) });
    expect(JSON.stringify(result)).not.toContain('42000000');
    // The package identifier typed on its own, spaced as printed, is already the canonical number.
    expect(await tracker.fetch('9210 0900 0000 0012 3456 79')).not.toHaveProperty('canonical_tracking_number');
  });

  it('rejects a number that is not a USPS number before any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch'));
    const lookup = new USPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch('1Z999AA10123456784');
    await expect(lookup).rejects.toThrow('USPS tracking numbers must contain 20 or 22 digits');
    await expect(lookup).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('builds the canonical tracking URL', () => {
    expect(uspsTrackingUrl(DELIVERED_NUMBER)).toBe(`https://tools.usps.com/tracking/${DELIVERED_NUMBER}`);
  });

  it.each([DELIVERED_NUMBER, '92000000000123456789012344', 'LZ123456785CN'])(
    'recognizes current and legacy links for the whole identifier %s', (number) => {
      for (const url of [uspsTrackingUrl(number), `${uspsTrackingUrl(number)}/`,
        `https://tools.usps.com/go/TrackConfirmAction?tLabels=${number}`]) {
        expect(parseTrackingInput(url)).toMatchObject({ trackingNumber: number, carrier: 'usps', confidence: 'high', source: 'link' });
      }
    },
  );

  it('does not claim a partial identifier in the tracking path', () => {
    expect(parseTrackingInput(`https://tools.usps.com/tracking/${DELIVERED_NUMBER}EXTRA`).carrier).not.toBe('usps');
  });
});

describe('USPS twenty-digit recognition', () => {
  it('asks USPS in the browser phase about twenty bare digits only for a lookup from the United States', () => {
    const browser = (number: string, countryHint?: string) => recognitionCandidates(number, { countryHint, phase: 'browser' }).map((row) => row.carrier);
    expect(browser('70201290000043947769', 'US')).toContain('usps');
    for (const countryHint of ['PL', 'DE', 'NZ', undefined]) expect(browser('70201290000043947769', countryHint), countryHint).not.toContain('usps');
    // Its 22-digit PICs are asked about wherever the lookup comes from.
    expect(browser('9405511899223456789014', 'PL')).toContain('usps');
  });
});
