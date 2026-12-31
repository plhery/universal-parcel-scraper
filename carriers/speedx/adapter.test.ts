// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { SpeedxTracker, adapter } from './adapter.js';
import { normalizeSpeedxNumber, parseSpeedx } from './parser.js';
import { shopHours } from './shop.js';
import { speedxRelayedStage, speedxStatus } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'SPXAAA000000000000000001';
const OTHER = 'SPXAAA000000000000000002';
const RSC = 'text/x-component';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DELIVERED = fixture('delivered.rsc');
const ABSENT = fixture('not-found.rsc');
const CHALLENGE = fixture('challenge.html');
const ABSENT_ROW: unknown = JSON.parse(ABSENT.split('\n').find((line) => line.startsWith('e:'))!.slice(2));

type Scan = Record<string, unknown>;
type Data = Record<string, unknown> & { events: unknown };

/** The delivered reply with the shipment view's data object changed in place. */
function withData(change: (data: Data, events: Scan[]) => void, body = DELIVERED): string {
  return body.split('\n').map((line) => {
    if (!line.startsWith('e:')) return line;
    const row: unknown = JSON.parse(line.slice(2));
    const stack = [row];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...(node as unknown[]));
      else if (node && typeof node === 'object') {
        const record = node as Record<string, unknown>;
        const data = record.data as Data | undefined;
        if (data && typeof data === 'object' && 'events' in data) change(data, data.events as Scan[]);
        else stack.push(...Object.values(record));
      }
    }
    return `e:${JSON.stringify(row)}`;
  }).join('\n');
}

/** A reply with one more row, as the page would stream another component. */
const withRow = (body: string, row: unknown) => `${body}f:${JSON.stringify(row)}\n`;
const shipmentElement = (data: unknown) => ['$', '$Ld', null, { data }];
const dataOf = (body: string) => {
  let found: Data | undefined;
  withData((data) => { found = data; }, body);
  return found!;
};
const parse = (body: string, number = NUMBER, type: string | null = RSC) => parseSpeedx(body, type, number);
const rsc = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': RSC, ...init.headers } });
const environment = (fetcher: typeof fetch, userAgent?: string) =>
  ({ fetcher, userAgent, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });

describe('SpeedX tracking page', () => {
  it('takes SPX, a three-letter hub and 12 or 18 digits', () => {
    expect(normalizeSpeedxNumber(' spxaaa 000000 000000 000001 ')).toBe(NUMBER);
    expect(normalizeSpeedxNumber('SPXAAA-0000-0000-0001')).toBe('SPXAAA000000000001');
    for (const number of ['SPXAAA00000000001', 'SPXAAA0000000000001', `${NUMBER}1`, 'SPXAA0000000000000000001',
      'SPXPH999999999980', 'SPX999999999999999999980', 'SPXAAA000000000001/X', `${NUMBER}?x=1`, `SPXAAA${'0'.repeat(60)}`]) {
      expect(() => normalizeSpeedxNumber(number)).toThrow(InvalidInputError);
    }
  });

  it('reads the shipment view as instants in each scan\'s zone, newest first, with the recipient\'s town and where the parcel was left', () => {
    const result = normalizeCarrierResult(parse(DELIVERED));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered. Position: Front Door', last_update: '2026-03-19T13:14:05-07:00', delivered_at: '2026-03-19T13:14:05-07:00',
      expected_delivery: null, destination_country: 'US', receiver_address: 'Recipient Town, EX', sender_name: 'Example Shop', delivery_note: 'Front Door' });
    expect(result.events?.map(({ time, description, location, provider_code, stage }) => [time, description, location, provider_code, stage])).toEqual([
      ['2026-03-19T13:14:05-07:00', 'Delivered. Position: Front Door', 'Example City, EX', '57201', 'delivered'],
      ['2026-03-19T08:02:40-07:00', 'Out for Delivery', 'Example City, EX', '57104', 'out_for_delivery'],
      ['2026-03-18T19:45:11-07:00', 'Processing at Designated Facility', 'Sample Hub, EX', '57102', 'in_transit'],
      ['2026-03-18T18:10:30-07:00', 'Arrival at Destination Facility', 'Sample Hub, EX', '57101', 'in_transit'],
      ['2026-03-17T17:20:08-05:00', 'Processing at Transit Facility', 'Transit Town, EX', '57113', 'in_transit'],
      ['2026-03-16T09:05:15-04:00', 'Processing at Origin Facility', 'Origin Town, EX', '52002', 'in_transit'],
      ['2026-03-16T00:41:45-04:00', 'Shipping Label Created', 'Origin Town, EX', '50001', 'registered'],
    ]);
    expect(result.events?.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    // The references, coordinates and masked postcodes stay out.
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|12\.345678|98\.765432|\*\*\*\*\*|America\//);
    for (const entry of statuses.entries) expect(speedxStatus(entry.code)?.stage).toBe(entry.stage);
  });

  it('maps unseen codes by category and leaves the rest to the shared wording rules', () => {
    expect(speedxStatus('59999', 'LAST_MILE_RETURNS')).toEqual({ status: 'exception', stage: 'returned' });
    expect(speedxStatus('59999', 'LAST_MILE_ATTEMPTED')).toEqual({ status: 'exception', stage: 'failed_attempt' });
    expect(speedxStatus('50999', 'PICKUP')).toBeUndefined();
    // On its way from the shipper to SpeedX, after the label.
    expect(speedxStatus('50002', 'PICKUP')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // A corrected delivery address is a fix, whatever its intercept category says.
    expect(speedxStatus('57401', 'LAST_MILE_INTERCEPT')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // So is a delivery instruction added or an updated address after the arrival at the destination facility.
    expect(speedxStatus('57114', 'LAST_MILE_INTERCEPT')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // The new label after that correction, and the note SpeedX writes once a parcel has had no scan for five days.
    expect(speedxStatus('57406', 'LAST_MILE_INTERCEPT')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(speedxStatus('57412', 'LAST_MILE_INTERCEPT')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // The day's delay note on a parcel not delivered that day goes out again: its code outranks an undelivered category.
    expect(speedxStatus('57409', 'LAST_MILE_UNDELIVERED')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // A review at the service center after the round is a problem, but no visit to the door.
    expect(speedxStatus('57649', 'LAST_MILE_ATTEMPTED')).toEqual({ status: 'exception', stage: 'exception' });
    // At a parcelshop after the round: the parcel waits for the recipient, who then collects it.
    expect(statusMapAnswer({ carrier: 'speedx', providerCode: '57701', description: 'Waiting for collection from Parcelshop' }))
      .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    // The round's drop at the parcelshop is not the delivery, whatever its delivered category says.
    expect(speedxStatus('57204', 'LAST_MILE_DELIVERED')).toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    expect(statusMapAnswer({ carrier: 'speedx', providerCode: '57702', description: 'Self picked up from Parcelshop' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    // A hold at the parcelshop that ran out uncollected is a problem, before the return to the shipper.
    expect(statusMapAnswer({ carrier: 'speedx', providerCode: '57703', description: 'Parcel expired in Parcelshop' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    // A pickup that failed at the shipper's leaves the parcel there: no delivery attempt.
    expect(statusMapAnswer({ carrier: 'speedx', providerCode: '51105', description: 'Pickup Failure:Vehicle Access Limitations' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // The arrival at the origin facility after the pickup is a transit scan, as the processing there.
    expect(statusMapAnswer({ carrier: 'speedx', providerCode: '52001', description: 'Arrived at Origin Facility' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    const result = parse(withData((_data, events) => {
      Object.assign(events[0]!, { eventCode: '59999', category: 'CLEARANCE', eventDescription: 'Held for review', eventSupplementalInfo: null });
    }));
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Held for review', last_update: '2026-03-19T13:14:05-07:00' });
    expect(result.current_stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toEqual({ time: '2026-03-19T13:14:05-07:00', description: 'Held for review', location: 'Example City, EX', provider_code: '59999' });
  });

  it('leaves the label without a place once the pickup is booked or made in another town', () => {
    const start = (code: string, city: string) => parse(withData((_data, events) => {
      const label = events[events.length - 1]!;
      events.splice(events.length - 1, 0, { ...label, eventId: 'd0000000000000000000000000000001', eventCode: code, category: 'PICKUP',
        eventDescription: code === '51001' ? 'Pickup Requested' : 'Parcel Picked Up', ts: '2026-03-16T06:41:45.000Z', location: city, city });
    })).events!.slice(-2).map(({ provider_code, location }) => [provider_code, location]);
    expect(start('51001', 'Shipper Town, EX')).toEqual([['51001', 'Shipper Town, EX'], ['50001', undefined]]);
    expect(start('51005', 'Shipper Town, EX')).toEqual([['51005', 'Shipper Town, EX'], ['50001', undefined]]);
    expect(start('51001', 'Origin Town, EX')).toEqual([['51001', 'Origin Town, EX'], ['50001', 'Origin Town, EX']]);
  });

  it('leaves the label without a place when the first scan after it stands in another town', () => {
    const label = (city: string, keep = 7) => parse(withData((_data, events) => {
      Object.assign(events[events.length - 1]!, { location: city, city });
      events.splice(0, 7 - keep);
    })).events!.at(-1)!;
    // The town of a later scan is none it started in.
    for (const city of ['Label Town, EX', 'Sample Hub, EX']) expect(label(city)).toMatchObject({ provider_code: '50001', description: 'Shipping Label Created' });
    for (const city of ['Label Town, EX', 'Sample Hub, EX']) expect(label(city)).not.toHaveProperty('location');
    // Before any scan, nothing says that the parcel starts elsewhere.
    expect(label('Label Town, EX', 1)).toMatchObject({ location: 'Label Town, EX' });
  });

  it('reads the drop at a parcelshop before the shop\'s waiting scan as a notice on the round', () => {
    const shop = (drop: boolean, waiting: boolean, note: string | null = null) => parse(withData((_data, events) => {
      const last = Object.assign(events[0]!, { eventCode: '57701', category: 'LAST_MILE_DELIVERED', eventDescription: 'Waiting for collection from Parcelshop', eventSupplementalInfo: null });
      const dropped = { ...last, eventId: 'c0000000000000000000000000000001', eventCode: '57204', eventDescription: 'Delivered to PUDO', eventSupplementalInfo: note, ts: '2026-03-19T19:56:05.000Z' };
      if (!waiting) events.shift();
      if (drop) events.splice(waiting ? 1 : 0, 0, dropped);
    }));
    const both = shop(true, true);
    expect(both.events?.slice(0, 3).map(({ provider_code, stage, stage_source }) => [provider_code, stage, stage_source]))
      .toEqual([['57701', 'ready_for_pickup', 'carrier_map'], ['57204', 'out_for_delivery', 'none'], ['57104', 'out_for_delivery', 'carrier_map']]);
    expect(both.current_stage).toBe('ready_for_pickup');
    // A night's delay note between the round and the drop leaves the drop on the round.
    const delayed = parse(withData((_data, events) => {
      const last = Object.assign(events[0]!, { eventCode: '57701', category: 'LAST_MILE_DELIVERED', eventDescription: 'Waiting for collection from Parcelshop', eventSupplementalInfo: null });
      events.splice(1, 0, { ...last, eventId: 'c0000000000000000000000000000001', eventCode: '57204', eventDescription: 'Delivered to PUDO', ts: '2026-03-19T19:56:05.000Z' },
        { ...last, eventId: 'c0000000000000000000000000000002', eventCode: '57409', category: 'LAST_MILE_UNDELIVERED', eventDescription: 'Delay in transit', ts: '2026-03-19T19:55:00.000Z' });
    }));
    expect(delayed.events?.slice(0, 3).map(({ provider_code, stage }) => [provider_code, stage]))
      .toEqual([['57701', 'ready_for_pickup'], ['57204', 'out_for_delivery'], ['57409', 'in_transit']]);
    // Without the shop's scan, the drop is the parcel ready for the recipient.
    const alone = shop(true, false);
    expect(alone.events?.[0]).toMatchObject({ provider_code: '57204', stage: 'ready_for_pickup', stage_source: 'carrier_map' });
    expect(alone.current_stage).toBe('ready_for_pickup');
    // Whatever place at the shop its note names, known or not, the drop is the same scan, on the round or alone.
    for (const position of ['Lobby', 'Front door', 'Side gate 3']) {
      const placed = shop(true, true, `Position: ${position}`);
      expect(placed.events?.[1]).toEqual(both.events?.[1]);
      expect(placed).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
      expect(shop(true, false, `Position: ${position}`)).toEqual(alone);
      // A forwarder relays it without the code.
      expect(speedxRelayedStage(`Delivered to PUDO. Position: ${position}`)).toBe('ready_for_pickup');
      expect(speedxRelayedStage(`Delivered. Position: ${position}`)).toBe('delivered');
    }
    // A note that names no position stays.
    expect(shop(true, true, 'Shop closed at noon').events?.[1]?.description).toBe('Delivered to PUDO. Shop closed at noon');
  });

  it('keeps a delivery entered after the nightly delay note written on it', () => {
    const result = parse(withData((_data, events) => {
      events.unshift({ ...events[0]!, eventId: 'c0000000000000000000000000000003', eventCode: '57409', category: 'LAST_MILE_UNDELIVERED',
        eventDescription: 'Delay in transit', eventSupplementalInfo: null, ts: '2026-03-21T05:59:00.000Z' });
    }));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered. Position: Front Door',
      delivered_at: '2026-03-19T13:14:05-07:00' });
    expect(result.events?.slice(0, 2).map(({ provider_code, stage, stage_source }) => [provider_code, stage, stage_source]))
      .toEqual([['57409', 'delivered', 'none'], ['57201', 'delivered', 'carrier_map']]);
  });

  it('reads the pickup after the return to the shipper as the return under way', () => {
    const result = parse(withData((_data, events) => {
      const last = Object.assign(events[0]!, { eventCode: '51005', category: 'PICKUP', eventDescription: 'Parcel Picked Up', eventSupplementalInfo: null });
      events.splice(1, 0, { ...last, eventId: 'c0000000000000000000000000000002', eventCode: '57303', category: 'LAST_MILE_RETURNS',
        eventDescription: 'Undelivered and Return to Shipper', ts: '2026-03-19T19:56:05.000Z' });
    }));
    expect(result.events?.slice(0, 2).map(({ provider_code, stage }) => [provider_code, stage])).toEqual([['51005', 'returned'], ['57303', 'returned']]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('prints the wording and its note as the page does', () => {
    const attempted = parse(withData((_data, events) => {
      Object.assign(events[1]!, { eventCode: '57614', category: 'LAST_MILE_ATTEMPTED', description: 'Ignored',
        eventDescription: 'Attempted Delivery: No access', eventSupplementalInfo: 'Back to the facility' });
    }));
    expect(attempted.events?.[1]).toMatchObject({ description: 'Attempted Delivery: No access. Back to the facility', stage: 'failed_attempt' });
    const bare = parse(withData((_data, events) => {
      Object.assign(events[0]!, { eventDescription: null });
      Object.assign(events[1]!, { eventDescription: '$undefined', description: 'Out for Delivery today' });
    }));
    expect(bare.events?.slice(0, 2).map((event) => event.description)).toEqual(['Delivered. Position: Front Door', 'Out for Delivery today']);
    const unworded = parse(withData((_data, events) => { Object.assign(events[0]!, { eventDescription: null, description: null }); }));
    expect(unworded.events?.[0]?.description).toBe('Delivered');
    expect(JSON.stringify(bare)).not.toMatch(/PRIVATE/);
  });

  it('reads where a delivery left the parcel, and the merchant as the sender', () => {
    const delivered = (note: unknown, change: Scan = {}) => parse(withData((_data, events) => { Object.assign(events[0]!, { eventSupplementalInfo: note }, change); }));
    const left = delivered('Position: Parcel Locker');
    expect(left.delivery_note).toBe('Parcel Locker');
    expect(viewerText(normalizeCarrierResult(left))).not.toContain('Parcel Locker');
    // Handed to the recipient, or to a parcelshop that keeps it for them, the parcel was left nowhere.
    for (const note of ['Position: Meet customer', 'Position:', null]) expect(delivered(note)).not.toHaveProperty('delivery_note');
    expect(delivered('Position: Front door', { eventCode: '57204', eventDescription: 'Delivered to PUDO' })).not.toHaveProperty('delivery_note');
    for (const merchant of [null, '$undefined', ' ']) expect(parse(withData((data) => { data.customerName = merchant; }))).not.toHaveProperty('sender_name');
  });

  it('reads the view\'s delivery estimate as a day while the parcel is on its way', () => {
    // The delivery scan goes, leaving the parcel on its round.
    const estimate = (edd: unknown) => parse(withData((data, events) => { data.edd = edd; events.shift(); })).expected_delivery;
    expect(estimate('2026-03-21')).toBe('2026-03-21');
    expect(estimate('$D2026-03-21T00:00:00.000Z')).toBe('2026-03-21');
    // An instant at another clock would need a zone to give its day; an empty or invalid one is none.
    for (const none of [null, '$undefined', '', '2026-03-21T06:59:59.000Z', '2026-02-30', 'Mar 21']) expect(estimate(none)).toBeNull();
    expect(parse(withData((data) => { data.edd = '2026-03-21'; })).expected_delivery).toBeNull();
  });

  it('reads the day a failed delivery is tried again as the expected one, until the next round', () => {
    const attempt = (note: string, after?: Record<string, unknown>) => parse(withData((data, events) => {
      data.edd = '2026-03-19';
      Object.assign(events[0]!, { eventCode: '57614', category: 'LAST_MILE_ATTEMPTED', eventDescription: 'Attempted Delivery: No access', eventSupplementalInfo: note });
      if (after) events.unshift({ ...events[0], eventId: 'synthetic-after', ts: '2026-03-20T08:00:00.000Z', eventSupplementalInfo: null, ...after });
    }));
    const note = 'The package is undeliverable and schedule to redelivery. Redelivery is Scheduled on March 21, 2026';
    expect(attempt(note)).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-03-21' });
    expect(attempt(note, { eventCode: '57102', category: 'LAST_MILE_ENROUTE', eventDescription: 'Processing at Designated Facility' }))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-03-21' });
    expect(attempt(note, { eventCode: '57104', category: 'LAST_MILE_ENROUTE', eventDescription: 'Out for Delivery' }))
      .toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-19' });
    expect(finishAdapterAnswer('speedx', attempt(note, { eventCode: '57104', category: 'LAST_MILE_ENROUTE', eventDescription: 'Out for Delivery' })).expected_delivery)
      .not.toBe('2026-03-21');
    expect(attempt('The package is undeliverable and schedule to redelivery').expected_delivery).toBe('2026-03-19');
  });

  it('keeps the UTC instant when the scan\'s zone is missing or unknown, and never reads the local clock', () => {
    const result = parse(withData((_data, events) => {
      Object.assign(events[0]!, { timeZone: 'Example/Nowhere' });
      Object.assign(events[1]!, { timeZone: null, localTs: '2026-03-19T23:59:59-07:00' });
      Object.assign(events[2]!, { localTs: '2001-01-01T00:00:00+14:00' });
    }));
    expect(result.events?.slice(0, 3).map((event) => event.time)).toEqual(['2026-03-19T20:14:05Z', '2026-03-19T15:02:40Z', '2026-03-18T19:45:11-07:00']);
    expect(result).toMatchObject({ last_update: '2026-03-19T20:14:05Z', delivered_at: '2026-03-19T20:14:05Z' });
  });

  it('orders scans by instant, keeps equal ones in the carrier\'s order and drops repeated event ids', () => {
    const result = parse(withData((data, events) => {
      const [delivered, out, ...rest] = events;
      const returned = { ...delivered!, eventId: 'b0000000000000000000000000000001', eventCode: '59999', category: 'LAST_MILE_RETURNS',
        description: '$undefined', eventDescription: 'Returned to sender', eventSupplementalInfo: 'At the depot', location: null };
      const twin = { ...rest[0]!, eventId: 'b0000000000000000000000000000002', eventDescription: 'Second scan' };
      data.events = [out, { ...out!, description: 'Repeated' }, ...rest.reverse(), returned, twin];
    }));
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to sender. At the depot' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.map(({ time, description, location }) => [time, description, location])).toEqual([
      ['2026-03-19T13:14:05-07:00', 'Returned to sender. At the depot', 'Example City, EX'],
      ['2026-03-19T08:02:40-07:00', 'Out for Delivery', 'Example City, EX'],
      ['2026-03-18T19:45:11-07:00', 'Second scan', 'Sample Hub, EX'],
      ['2026-03-18T19:45:11-07:00', 'Processing at Designated Facility', 'Sample Hub, EX'],
      ['2026-03-18T18:10:30-07:00', 'Arrival at Destination Facility', 'Sample Hub, EX'],
      ['2026-03-17T17:20:08-05:00', 'Processing at Transit Facility', 'Transit Town, EX'],
      ['2026-03-16T09:05:15-04:00', 'Processing at Origin Facility', 'Origin Town, EX'],
      ['2026-03-16T00:41:45-04:00', 'Shipping Label Created', 'Origin Town, EX'],
    ]);
    const placeless = parse(withData((_data, events) => {
      Object.assign(events[0]!, { location: null, city: null, state: null });
    }));
    expect(placeless.events?.[0]).not.toHaveProperty('location');
  });

  it('reads only the sentence naming the number as an unknown number, never the 404 template', () => {
    expect(() => parse(ABSENT)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    // Every page carries Next's generic not-found template; without the view it proves nothing.
    expect(DELIVERED).toContain('404: This page could not be found.');
    const templateOnly = DELIVERED.split('\n').filter((line) => !line.startsWith('e:')).join('\n');
    // SpeedX serves the number's page without the view in short spells; the parcel answers later.
    expect(() => parse(templateOnly)).toThrowError(expect.objectContaining({
      kind: 'indeterminate', message: 'SpeedX served the tracking page without the shipment view',
    }));
    // Without the route naming the number, it is another page; the reason says which.
    expect(() => parse(templateOnly, OTHER)).toThrowError(expect.objectContaining({ kind: 'schema', reason: 'other_route' }));
    expect(() => parse(templateOnly.replace(`["id","${NUMBER}","d"]`, '["id","x","d"]')))
      .toThrowError(expect.objectContaining({ kind: 'schema', reason: 'other_route' }));
    expect(() => parse(templateOnly.replace(`["id","${NUMBER}","d"]`, '"x"'))).toThrowError(expect.objectContaining({ kind: 'schema', reason: 'unrouted' }));
    for (const page of [
      ABSENT.replace('is available at this time', 'is unavailable'),
      ABSENT.replace(`"children":"${NUMBER}"`, '"children":"$undefined"'),
    ]) expect(() => parse(page)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('binds the shipment and the absence sentence to the requested number', () => {
    expect(() => parse(DELIVERED, OTHER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(ABSENT, OTHER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const page of [
      withData((data) => { data.trackingNumber = OTHER; }),
      withData((data) => { data.trackingNumber = NUMBER.toLowerCase(); }),
      withData((data) => { delete data.trackingNumber; }),
      withData((data) => { delete data.events; }),
      // Two different shipments, or a shipment next to an absence, are not one answer.
      withRow(DELIVERED, shipmentElement(dataOf(withData((data) => { data.trackingNumber = OTHER; })))),
      withRow(DELIVERED, shipmentElement({ ...dataOf(DELIVERED), events: [] })),
      withRow(DELIVERED, ABSENT_ROW),
    ]) expect(() => parse(page)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(withData((data) => { delete data.events; }))).toThrowError(expect.objectContaining({ kind: 'schema', reason: 'view_incomplete' }));
    // The same object streamed twice is still one shipment.
    expect(parse(withRow(DELIVERED, shipmentElement(dataOf(DELIVERED)))).events).toHaveLength(7);
  });

  it('keeps a row whole when its strings hold the line separators Flight leaves raw', () => {
    const page = withData((data, events) => {
      Object.assign(data, { recipientAddress: 'Apt 4\u{2028}Main St', customerName: 'Shop\u{2029}Name' });
      events[1]!.eventSupplementalInfo = 'On the van\u{2028}today';
    });
    expect(page).toMatch(/\u{2028}Main St.*\u{2029}Name/u);
    const result = parse(page);
    expect(result.events).toHaveLength(7);
    expect(result.events?.[1]?.description).toBe('Out for Delivery. On the van today');
  });

  it('reads an empty reply or a server render failure as proving nothing', () => {
    const pageRow = /^e:.*$/m;
    for (const [body, type] of [['', RSC], [' \n', RSC], ['', null], ['', 'text/html'],
      [DELIVERED.replace(pageRow, 'e:E{"digest":"1234567890"}'), RSC], [DELIVERED.replace(pageRow, 'e:E{}'), RSC]] as const) {
      expect(() => parse(body, NUMBER, type)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // Next's notFound() and redirect() travel as error rows too: a changed page, not an outage.
    for (const digest of ['NEXT_NOT_FOUND', 'NEXT_HTTP_ERROR_FALLBACK;404', 'NEXT_REDIRECT;replace;/;307;']) {
      const page = DELIVERED.replace(pageRow, `e:E${JSON.stringify({ digest })}`);
      expect(() => parse(page)).toThrowError(expect.objectContaining({ kind: 'schema' }));
      expect(() => parse(`${page}f:E{"digest":"1"}\n`)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    // A failed side component does not hide the shipment or the absence sentence.
    expect(parse(`${DELIVERED}f:E{"digest":"1"}\n`).events).toHaveLength(7);
    expect(() => parse(`${ABSENT}f:E{"digest":"1"}\n`)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
  });

  it('rejects web pages and changed replies', () => {
    for (const [body, type] of [[CHALLENGE, 'text/html; charset=utf-8'], [DELIVERED, 'text/html'], [CHALLENGE, RSC], [CHALLENGE, null]] as const) {
      expect(() => parse(body, NUMBER, type)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    }
    for (const [body, type] of [[DELIVERED, 'application/json'], [DELIVERED, null], ['0:"x"\n', RSC]] as const) {
      expect(() => parse(body, NUMBER, type)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    for (const change of [
      (_data: Data, events: Scan[]) => { events[0]!.ts = '2026-03-19T13:14:05-07:00'; },
      (_data: Data, events: Scan[]) => { events[0]!.ts = '2026-02-30T12:00:00.000Z'; },
      (_data: Data, events: Scan[]) => { events[0]!.ts = null; },
      (_data: Data, events: Scan[]) => { events[0]!.ts = 1_776_369_115_000; },
      (_data: Data, events: Scan[]) => { Object.assign(events[0]!, { description: null, eventDescription: null, eventSupplementalInfo: null, eventCode: '57104' }); },
      (_data: Data, events: Scan[]) => { events[1]!.eventDescription = '$1:props:data'; },
      (_data: Data, events: Scan[]) => { events[1]!.timeZone = { name: 'America/Chicago' }; },
      (_data: Data, events: Scan[]) => { events[1]!.eventCode = { code: '57104' }; },
      (data: Data) => { data.events = 'none'; },
      (data: Data, events: Scan[]) => { data.events = Array.from({ length: 501 }, () => events[0]); },
      (data: Data) => { data.events = [null]; },
    ]) expect(() => parse(withData(change))).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(withData((data) => { data.events = []; }))).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });
});

describe('SpeedX adapter', () => {
  it('asks the tracking page once for its server components, with the host User-Agent', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => rsc(DELIVERED));
    const result = await adapter(environment(fetcher, 'ExampleHost/1.0')).track({ number: ' spxaaa-000000 000000-000001 ' });
    expect(result.events).toHaveLength(7);
    await adapter(environment(fetcher)).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const agents: (string | null)[] = [];
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toBe(`https://tracking.speedx.io/${NUMBER}`);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(headers.get('RSC')).toBe('1');
      expect(headers.has('Cookie')).toBe(false);
      expect(headers.has('Authorization')).toBe(false);
      agents.push(headers.get('User-Agent'));
    }
    expect(agents).toEqual(['ExampleHost/1.0', DEFAULT_USER_AGENT]);
  });

  it('answers an unknown number as not found, a web page as a challenge and an empty reply as inconclusive, even with HTTP 200', async () => {
    await expect(adapter(environment(vi.fn<typeof fetch>(async () => rsc(ABSENT)))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found' });
    const page = vi.fn<typeof fetch>(async () => new Response(CHALLENGE, { headers: { 'Content-Type': 'text/html' } }));
    await expect(adapter(environment(page)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(vi.fn<typeof fetch>(async () => rsc('')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.each([[404, 'transport', 1], [410, 'transport', 1], [403, 'challenge', 1], [500, 'indeterminate', 2], [502, 'indeterminate', 2],
    [503, 'maintenance', 1]])(
    'keeps HTTP %s distinct from an unknown number, asking again only after a reply that proves nothing', async (status, kind, calls) => {
      const fetcher = vi.fn<typeof fetch>(async () => new Response('Failure', { status }));
      await expect(new SpeedxTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(calls);
    });

  it('asks once more after a reply without the view, a 502 or a request that ran out of its time, and reads the answer', async () => {
    for (const first of [async () => rsc(''), async () => new Response('Bad gateway', { status: 502 })]) {
      const fetcher = vi.fn<typeof fetch>(first).mockImplementationOnce(first).mockImplementationOnce(async () => rsc(DELIVERED));
      await expect(new SpeedxTracker({ fetcher }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    // An unknown number is a definite answer and is not asked again.
    const absent = vi.fn<typeof fetch>(async () => rsc(ABSENT));
    await expect(new SpeedxTracker({ fetcher: absent }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(absent).toHaveBeenCalledOnce();
    // A request that fails to reach the page is asked again too. The first request keeps 25 seconds of the default
    // budget, and the retry gets the rest.
    const timeouts = vi.spyOn(AbortSignal, 'timeout');
    try {
      const unreachable = vi.fn<typeof fetch>(async () => rsc(DELIVERED)).mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(new SpeedxTracker({ fetcher: unreachable }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
      expect(unreachable).toHaveBeenCalledTimes(2);
      const limits = timeouts.mock.calls.map(([ms]) => ms);
      expect(limits).toContain(25_000);
      expect(limits.filter((ms) => ms > 25_000 && ms <= 45_000).length).toBeGreaterThanOrEqual(2);
    } finally { timeouts.mockRestore(); }
  });

  it('names the parcelshop a parcel waits at from Vinted Go\'s map, by the position of the shop\'s own scan', async () => {
    const at = (eventCode: string, more: Scan = {}) => withData((_data, events) => {
      const last = Object.assign(events[0]!, { eventCode: '57701', category: 'LAST_MILE_PUDO', eventDescription: 'Waiting for collection from Parcelshop',
        eventSupplementalInfo: null, latitude: '12.345678', longitude: '-98.765432', ...more });
      if (eventCode !== '57701') events.unshift({ ...last, eventId: 'c0000000000000000000000000000001', eventCode, eventDescription: 'Self picked up from Parcelshop', ts: '2026-03-20T19:56:05.000Z' });
    });
    const shop = (name: string, lat: number, lng: number, more = {}) => ({ id: 1, point_type: 'parcel_shop', name, country_code: 'US', state: 'Example State',
      address: '1 Example Street ', city: 'Example City', postal_code: '00000', lat, lng, ...more });
    const map = (...points: unknown[]) => rsc(`1:"$Sreact.fragment"\n5:["$","section",null,{"children":["$","$L1f",null,${JSON.stringify({ points, pointsError: null })}]}]\n`);
    const track = async (page: string, answer: () => Response | Promise<Response>) => {
      const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).startsWith('https://tracking.speedx.io/') ? rsc(page) : answer()));
      const result = await new SpeedxTracker({ fetcher }).fetch(NUMBER);
      return { point: result.pickup_point, stage: result.current_stage, asked: fetcher.mock.calls.slice(1).map(([url]) => new URL(String(url))) };
    };
    const near = shop('Example Neighbour', 12.3457789, -98.7654321);
    const waiting = await track(at('57701'), () => map(near, shop('Example Shop ', 12.3456782, -98.7654324)));
    expect(waiting).toMatchObject({ stage: 'ready_for_pickup', point: 'Example Shop\n1 Example Street\nExample City, Example State 00000' });
    expect(waiting.asked.map(({ origin, pathname }) => origin + pathname)).toEqual(['https://vintedgo.com/en/carrier-locations']);
    expect(JSON.parse(waiting.asked[0]!.searchParams.get('bounds')!)).toEqual({ south: 12.345178, west: -98.765932, north: 12.346178, east: -98.764932 });
    expect(waiting.asked[0]!.href).not.toContain(NUMBER);
    expect(await track(at('57702'), () => map(shop('Example Shop', 12.3456782, -98.7654324)))).toMatchObject({ stage: 'delivered', point: expect.stringContaining('Example Shop') });
    // A shop some metres away, two shops at the position, no shop, a failed map: the history stands without a point.
    for (const answer of [() => map(near), () => map(shop('Example Shop', 12.3456782, -98.7654324), shop('Example Other', 12.3456782, -98.7654324)),
      () => map(), () => new Response('Forbidden', { status: 403 }), () => rsc('0:{')]) {
      expect(await track(at('57701'), answer)).toMatchObject({ stage: 'ready_for_pickup', point: undefined });
    }
    // So it does when the map is still silent as the lookup's time runs out.
    const silent = vi.fn<typeof fetch>(async (url, init) => (String(url).startsWith('https://tracking.speedx.io/') ? rsc(at('57701'))
      : new Promise((_, reject) => { init!.signal!.addEventListener('abort', () => { reject(init!.signal!.reason); }); })));
    const late = await new SpeedxTracker({ fetcher: silent }).fetch(NUMBER, { budgetMs: 1_200 });
    expect([late.current_stage, late.pickup_point, silent.mock.calls.length]).toEqual(['ready_for_pickup', undefined, 2]);
    // Without the shop's own position nothing is asked, nor for a parcel left at the recipient's door.
    for (const page of [at('57701', { latitude: null, longitude: null }), at('57701', { latitude: '0.000000', longitude: '0.000000' }), DELIVERED]) {
      expect((await track(page, () => map())).asked).toEqual([]);
    }
  });

  it('shows when the shop a parcel waits at is open, on the days Vinted Go\'s map tells whole', async () => {
    const now = new Date('2026-03-18T20:00:00Z');
    const opening = (day: string, from: string, until: string, end = day) => ({ opens_at: `2026-03-${day}T${from}:00-05:00`, closes_at: `2026-03-${end}T${until}:00-05:00` });
    const shop = (periods: unknown, more = {}) => ({ time_zone: 'America/Chicago', operational_status: { status: 'Normal' }, open_periods: periods, ...more });
    // The hours of the weekdays from Wednesday 18 March on, and the dates told as closed.
    const told = (periods: unknown, more = {}) => {
      const hours = shopHours(shop(periods, more), now);
      return hours && [Object.fromEntries((hours.week ?? []).flatMap((day, index) => (day ? [[index + 1, day]] : []))), hours.days ?? {}];
    };
    // The last day listed may have a second opening the list had no room for.
    expect(shopHours(shop([opening('18', '09:00', '19:00'), opening('19', '09:00', '19:00'), opening('20', '09:00', '19:00')]), now)).toEqual({
      time_zone: 'America/Chicago', read_at: '2026-03-18T20:00:00Z', week: [null, null, [['09:00', '19:00']], [['09:00', '19:00']], null, null, null] });
    // A day the list passes over is closed. Today, when nothing more is listed for it, is not told: its opening may be over.
    expect(told([opening('20', '09:00', '19:00'), opening('21', '10:00', '00:00', '22'), opening('23', '09:00', '19:00')])).toEqual([
      { 5: [['09:00', '19:00']], 6: [['10:00', '24:00']] }, { '2026-03-19': [], '2026-03-22': [] }]);
    // A weekday's hours hold for seven days, so those of a day further ahead are not told for the one before it.
    expect(told([opening('18', '09:00', '19:00'), opening('26', '10:00', '14:00'), opening('27', '09:00', '19:00')])).toEqual([
      { 3: [['09:00', '19:00']] }, Object.fromEntries([19, 20, 21, 22, 23, 24, 25].map((day) => [`2026-03-${day}`, []]))]);
    expect(told([opening('19', '09:00', '12:00'), opening('19', '13:00', '18:00'), opening('20', '09:00', '12:00')])).toEqual([{ 4: [['09:00', '12:00'], ['13:00', '18:00']] }, {}]);
    expect(told([opening('19', '18:00', '02:00', '20'), opening('20', '18:00', '23:00'), opening('21', '18:00', '23:00')])).toEqual([{ 5: [['18:00', '23:00']] }, {}]);
    for (const [periods, more] of [[[]], [null], [[opening('18', '09:00', '19:00')]], [[{ opens_at: null, closes_at: null }, opening('20', '09:00', '19:00')]],
      [[opening('19', '09:00', '19:00'), opening('20', '09:00', '19:00')], { operational_status: { status: 'Closed' } }],
      [[opening('19', '09:00', '19:00'), opening('20', '09:00', '19:00')], { time_zone: 'Example/Zone' }]] as [unknown, object?][]) {
      expect(told(periods, more), JSON.stringify([periods, more])).toBeNull();
    }

    // In a lookup, the parcel that waits has them and the one collected there does not.
    const soon = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const listed = { ...shop([1, 2, 3].map((offset) => ({ opens_at: `${soon(offset)}T09:00:00-05:00`, closes_at: `${soon(offset)}T19:00:00-05:00` }))), id: 1,
      point_type: 'parcel_shop', name: 'Example Shop', address: '1 Example Street', city: 'Example City', state: 'Example State', postal_code: '00000', lat: 12.3456782, lng: -98.7654324 };
    const lookup = async (collected: boolean) => {
      const page = withData((_data, events) => {
        const last = Object.assign(events[0]!, { eventCode: '57701', category: 'LAST_MILE_PUDO', eventDescription: 'Waiting for collection from Parcelshop',
          eventSupplementalInfo: null, latitude: '12.345678', longitude: '-98.765432' });
        if (collected) events.unshift({ ...last, eventId: 'c0000000000000000000000000000001', eventCode: '57702', eventDescription: 'Self picked up from Parcelshop', ts: '2026-03-20T19:56:05.000Z' });
      });
      const fetcher = vi.fn<typeof fetch>(async (url) => rsc(String(url).startsWith('https://tracking.speedx.io/') ? page
        : `1:"$Sreact.fragment"\n5:["$","section",null,{"children":["$","$L1f",null,${JSON.stringify({ points: [listed] })}]}]\n`));
      return new SpeedxTracker({ fetcher }).fetch(NUMBER);
    };
    const waiting = await lookup(false);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: expect.stringContaining('Example Shop'), pickup_hours: { time_zone: 'America/Chicago' } });
    expect(waiting.pickup_hours?.week).toContainEqual([['09:00', '19:00']]);
    const collected = await lookup(true);
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: expect.stringContaining('Example Shop') });
    expect(collected).not.toHaveProperty('pickup_hours');
  });

  it('reports a rate limit with its Retry-After', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('Slow down', { status: 429, headers: { 'Retry-After': '120' } }));
    await expect(new SpeedxTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120_000 });
  });

  it('rejects invalid input before I/O and bounds cancellation, elapsed time and response size', async () => {
    const unused = vi.fn<typeof fetch>();
    for (const number of ['SPXAAA0000000000001', `${NUMBER}/../x`, 'SPX'.repeat(30)]) {
      await expect(new SpeedxTracker({ fetcher: unused }).fetch(number)).rejects.toThrow(InvalidInputError);
    }
    await expect(new SpeedxTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const controller = new AbortController();
    const cancelled = vi.fn<typeof fetch>(async (_url, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      return rsc(DELIVERED);
    });
    await expect(new SpeedxTracker({ fetcher: cancelled }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    const slow = vi.fn<typeof fetch>(async (_url, init) => {
      await new Promise<void>((resolve) => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted();
      return rsc(DELIVERED);
    });
    await expect(new SpeedxTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const late = vi.fn<typeof fetch>(async (_url, init) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 20_000);
          init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
        });
        return rsc(DELIVERED);
      });
      // A slow evening render inside the default budget is still read.
      const read = new SpeedxTracker({ fetcher: late }).fetch(NUMBER);
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(read).resolves.toMatchObject({ status: 'delivered' });
    } finally { vi.useRealTimers(); }
    const huge = vi.fn<typeof fetch>(async () => rsc('x'.repeat(1_000_001)));
    await expect(new SpeedxTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
