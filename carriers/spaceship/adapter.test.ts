import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { normalizeSpaceshipNumber, parseSpaceship, SPACESHIP_LOOKUP } from './parser.js';
import catalog from './carrier.json' with { type: 'json' };
import { spaceshipStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
interface Reply { [key: string]: unknown; trackingNumber: string; ssid: string; tracking: { checkpoints: Record<string, unknown>[]; lastMile: unknown; expectedDeliveryDate: unknown } }
const label = (): Reply => JSON.parse(text('label.json')) as Reply;
const NUMBER = label().trackingNumber;
const SSID = label().ssid;
const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());

const scan = (subtag: string, message: string, checkpointTime: string | null, place: Record<string, string> = {}) => ({
  type: 'aftership', tag: subtag.split('.')[0], subtag, message, city: null, state: null, country: null, location: null, checkpointTime, ...place });
/** The sample's reply with these scans after its own, oldest first, and other changes. */
const withScans = (scans: unknown[], changes: Record<string, unknown> = {}, tracking: Record<string, unknown> = {}) => {
  const reply = label();
  return { ...reply, ...changes, tracking: { ...reply.tracking, ...tracking, checkpoints: [...reply.tracking.checkpoints, ...scans] } };
};

describe('Spaceship numbers', () => {
  it('takes its own numbers, and those of the carriers it books with', () => {
    expect(normalizeSpaceshipNumber(` ${NUMBER.slice(0, 2)} ${NUMBER.slice(2).toLowerCase()} `)).toBe(NUMBER);
    expect(normalizeSpaceshipNumber('sshk-501760666')).toBe('SSHK501760666');
    expect(normalizeSpaceshipNumber('1Z0000000000000000')).toBe('1Z0000000000000000');
    for (const other of ['', 'SS1', 'SPACESHIP', 'SS/0000000000199', `SS${'0'.repeat(40)}`]) {
      expect(() => normalizeSpaceshipNumber(other), other).toThrow('Spaceship tracking numbers are letters and digits');
    }
  });

  it('is detected by both of its shapes alone', () => {
    for (const number of [NUMBER, SSID, 'SSHK501760666']) {
      expect(detectCarrierMatch(number), number.slice(0, 4)).toMatchObject({ carrier: 'spaceship', confidence: 'high' });
    }
    for (const number of ['SS000000000199', 'SS00000000000199', 'SSHK0000199', 'SSJ0000000199YQ']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('spaceship');
    }
  });

  it('reads the seller’s link, whichever of the shipment’s numbers it carries', () => {
    for (const number of [NUMBER, SSID, '1Z0000000000000000']) {
      expect(parseTrackingInput(catalog.portal.url.replace('{trackingNumber}', number)), number.slice(0, 4))
        .toMatchObject({ carrier: 'spaceship', trackingNumber: number });
    }
  });
});

describe('Spaceship tracking', () => {
  it('asks for the number in the path', async () => {
    const fetcher = replying(() => json(text('label.json')));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`${SPACESHIP_LOOKUP}${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { Accept: 'application/json', 'x-locale': 'en' } });
  });

  it('reads a booked label', () => {
    expect(viewerText(parseSpaceship(label(), NUMBER))).not.toContain('Petites Roches');
    expect(parseSpaceship(label(), NUMBER)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', provider_code: 'preparing.label_created',
      last_status_text: 'Label created. Last-mile tracking number to be provided in a subsequent update.',
      last_update: '2026-12-24T10:01:55Z', expected_delivery: null, receiver_address: 'Plateau des Petites Roches',
      destination_country: 'FR', service_name: 'Spaceship Air - Economy', weight_kg: 0.05, dimensions_text: '20 × 15 × 1 cm',
      events: [
        { time: '2026-12-24T10:01:55Z', description: 'Label created. Last-mile tracking number to be provided in a subsequent update.',
          provider_code: 'preparing.label_created', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-12-24T18:01:54+08:00', description: 'Shipment information received',
          provider_code: 'preparing.info_received', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
  });

  it('reads a delivered parcel, its places as the page joins them', () => {
    const result = parseSpaceship(withScans([
      scan('in_transit.arrived_spaceship_facility', 'Arrived at Spaceship Facility', '2026-12-25T09:00:00+08:00', { country: 'HK' }),
      scan('in_transit.arrival_scanned', 'Arrival at sorting centre', '2026-12-28T06:00:00+01:00', { location: 'Example Hub', city: 'Example', state: 'Example', country: 'FR' }),
      scan('delivered.signed', 'Delivered and signed', '2026-12-29T11:30:00.000+01:00', { city: 'Example' }),
    ], { brandingConfig: { orgName: 'Example Shop' } }, { expectedDeliveryDate: '2026-12-29T17:03:24.088Z' }), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-12-29T11:30:00+01:00',
      expected_delivery: '2026-12-29', sender_name: 'Example Shop' });
    expect(result.events!.map(({ location }) => location)).toEqual(['Example', 'Example Hub, Example, FR', 'HK', undefined, undefined]);
  });

  it('keeps the reply’s order, newest first, when a clock has no offset, and a scan without a clock', () => {
    const { events, last_update, last_update_local } = parseSpaceship(withScans([
      scan('in_transit.departure_scanned', 'Departed', '2026-12-26T10:00:00'), scan('in_transit.on_the_way', 'On its way', null),
      scan('arrived_destination.out_for_delivery', 'Out for delivery', '2026-12-26T09:00:00'),
    ]), NUMBER);
    expect(events!.map(({ time, local_time }) => time ?? local_time)).toEqual(
      ['2026-12-26T09:00:00', undefined, '2026-12-26T10:00:00', '2026-12-24T10:01:55Z', '2026-12-24T18:01:54+08:00']);
    expect({ last_update, last_update_local }).toEqual({ last_update: null, last_update_local: '2026-12-26T09:00:00' });
  });

  it('hands a parcel of its own to the last-mile carrier', () => {
    const tracked = (lastMile: unknown, scans: unknown[] = []) => {
      const { delivery_carrier, delivery_tracking_number } = parseSpaceship(withScans(scans, {}, { lastMile }), NUMBER);
      return { delivery_carrier, delivery_tracking_number };
    };
    expect(tracked(null)).toEqual({});
    expect(tracked({ carrierName: 'Colissimo', trackingNumber: '6a 00000000199' })).toEqual({ delivery_carrier: 'la-poste', delivery_tracking_number: '6A00000000199' });
    // Several networks are called Gofo: the number tells which one has it.
    expect(tracked({ carrierName: 'Gofo', trackingNumber: 'GFUS01000000000199' })).toEqual({ delivery_tracking_number: 'GFUS01000000000199' });
    expect(tracked({ trackingNumber: NUMBER })).toEqual({});
    const told = [scan('preparing.info_received', 'Shipment information received. Last mile tracking number: GFUS01000000000199 – Last mile tracking carrier: Gofo', '2026-12-25T09:00:00+08:00')];
    expect(tracked(null, told)).toEqual({ delivery_tracking_number: 'GFUS01000000000199' });
    expect(tracked({ carrierName: 'UniUni', trackingNumber: 'UUS0000000000199' }, told)).toMatchObject({ delivery_carrier: 'uniuni' });
    expect(parseSpaceship(withScans(told), NUMBER).last_status_text).toBe('Shipment information received');
  });

  it('gives its tracking number when asked by the shipment id, and another carrier’s label to that carrier', () => {
    expect(parseSpaceship(label(), SSID)).toMatchObject({ canonical_tracking_number: NUMBER });
    expect(parseSpaceship(label(), SSID).delivery_tracking_number).toBeUndefined();
    const ups = withScans([], { trackingNumber: '1Z0000000000000000', carrier: { slug: 'ups', name: 'UPS' } });
    const byId = parseSpaceship(ups, SSID);
    expect(byId).toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: '1Z0000000000000000' });
    expect(byId.canonical_tracking_number).toBeUndefined();
    const byNumber = parseSpaceship(ups, '1Z0000000000000000');
    expect(byNumber).toMatchObject({ delivery_carrier: 'ups' });
    expect(byNumber.delivery_tracking_number).toBeUndefined();
  });

  it('shows a cancelled label as cancelled, with or without scans', () => {
    const cancelled = { status: 'exception', current_stage: 'exception', last_status_text: 'Cancelled' };
    expect(parseSpaceship(withScans([], { status: 'label_cancelled' }), NUMBER)).toMatchObject({ ...cancelled, events: [{}, {}] });
    expect(parseSpaceship({ ...label(), status: 'label_cancel_requested', tracking: null }, NUMBER)).toMatchObject({ ...cancelled, last_update: null, summary_only: true, events: [] });
  });

  it('leaves the seller’s order and contact details out, and the size of several packages', () => {
    const reply = withScans([], { orderRef: 'ORDER-199', trackingPageConfig: { email: 'shop@example.com', phone: '00000199' },
      totalWeight: 2, totalWeightUnit: 'lb', packages: [...label().packages as unknown[], ...label().packages as unknown[]] });
    const result = parseSpaceship(reply, NUMBER);
    expect(JSON.stringify(result)).not.toMatch(/ORDER-199|example\.com|00000199/);
    expect(result.weight_kg).toBe(0.907);
    expect(result.dimensions_text).toBeUndefined();
  });

  it('keeps an unknown number, an empty history, a refusal and a moved route apart', async () => {
    const cases: [Response, string][] = [
      [json(text('not-found.json'), { status: 404 }), 'not_found'],
      [json({ message: 'Cannot GET' }, { status: 404 }), 'transport'],
      [json({ ...label(), trackingNumber: 'SS0000000000199', ssid: 'SSHK00000199' }), 'indeterminate'],
      [json({ message: 'Forbidden' }, { status: 403 }), 'challenge'],
      [new Response('<title>Just a moment...</title>', { status: 403, headers: { 'Content-Type': 'text/html' } }), 'challenge'],
      [new Response('<title>Spaceship</title>', { headers: { 'Content-Type': 'text/html' } }), 'schema'],
      [new Response(null, { status: 302, headers: { Location: 'https://www.spaceshipapp.com/' } }), 'transport'],
      [json({}, { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [json('{broken'), 'schema'],
      [json([]), 'schema'],
      [json({ ...label(), trackingNumber: null, ssid: null }), 'schema'],
      [json({ ...label(), tracking: { checkpoints: {} } }), 'schema'],
    ];
    for (const [index, [response, kind]] of cases.entries()) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), `${index} ${kind}`).rejects.toMatchObject({ kind });
    }
  });

  it('says it lists a shipment that has no scan yet', () => {
    expect(() => parseSpaceship({ ...label(), tracking: { checkpoints: [], lastMile: null } }, NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('refuses a scan without words or with a clock that is none', () => {
    for (const row of [scan('in_transit.on_the_way', ' ', null), scan('in_transit.on_the_way', 'On its way', '2026-02-30T10:00:00Z'),
      scan('in_transit.on_the_way', 'On its way', '26/12/2026'), 'On its way']) {
      expect(() => parseSpaceship(withScans([row]), NUMBER), JSON.stringify(row)).toThrow(/invalid scan|without its wording/);
    }
  });

  it('sends a request that fails to reach the service once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(json(text('label.json')));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ status: 'pending' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a number it holds, one without a scan included, and not one it does not', async () => {
    await expect(carrier(replying(() => json(text('label.json')))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(carrier(replying(() => json({ ...label(), tracking: null }))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(carrier(replying(() => json(text('not-found.json'), { status: 404 }))).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });
});

describe('Spaceship status map', () => {
  it('stages every sub-tag its documentation lists, once each', () => {
    expect(new Set(statuses.entries.map(({ code }) => code)).size).toBe(statuses.entries.length);
    for (const { code, wording, stage } of statuses.entries) expect(statusMap.stage(code, normalizeStatusWording(wording)), code).toBe(stage);
  });

  it('lets the catch-all and an unlisted sub-tag yield to words, but not to a delivery', () => {
    const stage = (code: string | null, wording: string) => spaceshipStage(code, wording)?.stage;
    expect(stage('in_transit.on_the_way', 'Example wording')).toBe('in_transit');
    expect(stage('in_transit.on_the_way', 'Held by customs')).toBe('customs');
    expect(stage('in_transit.on_the_way', 'Delivered to airline')).toBe('in_transit');
    expect(stage('in_transit.arrival_scanned', 'Held by customs')).toBe('in_transit');
    expect(stage('exception.example', 'Example wording')).toBe('exception');
    expect(stage('arrived_destination.example', 'Example wording')).toBeUndefined();
    expect(stage(null, 'Out for delivery')).toBe('out_for_delivery');
  });

  it('moves nothing for a notice about the feed', () => {
    expect(statusGapNote(statusMap, 'expired.no_recent_updates', 'example')).toMatch(/keeps the stage/);
    const result = parseSpaceship(withScans([scan('in_transit.departure_scanned', 'Departed', '2026-12-26T10:00:00+08:00'),
      scan('expired.no_recent_updates', 'No tracking information', '2027-01-26T10:00:00+08:00')]), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Departed', last_update: '2027-01-26T10:00:00+08:00' });
  });
});
