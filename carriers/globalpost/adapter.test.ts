import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { adapter, GlobalpostTracker, globalpostTrackingUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { normalizeGlobalpostNumber, parseGlobalpost } from './parser.js';
import { globalpostStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'GPSIZZ9900000017US';
const IN_TRANSIT = 'GPPIZZ9900000025US';
const UNKNOWN = 'GPEIZZ9900000033US';
const RETURNED = 'GPPIZZ9900000041US';
const RENDERED = 'GPSIZZ9900000058US';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const changed = (name: string, from: string | RegExp, to: string) => {
  const html = fixture(name);
  const next = html.replace(from, to);
  if (next === html) throw new Error(`The ${name} fixture has no ${String(from)}`);
  return next;
};
// The fixture with each place replaced wherever it appears.
const placed = (name: string, places: Record<string, string>) => Object.entries(places).reduce((html, [from, to]) => {
  if (!html.includes(from)) throw new Error(`The ${name} fixture has no ${from}`);
  return html.replaceAll(from, to);
}, fixture(name));
// The page as it read on a day, without the later days' scans.
const asOf = (html: string, day: string) => {
  const first = html.indexOf('<div class="trackingEvents-day-wrapper">');
  const start = html.lastIndexOf('<div class="trackingEvents-day-wrapper">', html.indexOf(`</strong>, ${day}</div>`));
  if (first < 0 || start < first) throw new Error(`The page has no ${day}`);
  return html.slice(0, first) + html.slice(start);
};
// The in-transit parcel with its USPS scans at towns of Illinois.
const illinois = () => placed('in-transit', { 'SAMPLE IL': 'CHICAGO IL', 'SAMPLE STREAM,IL': 'CAROL STREAM,IL', 'SAMPLETOWN,IL': 'CHICAGO,IL' });
const clocks = (result: ReturnType<typeof parseGlobalpost>) => result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null]);
const SERVICE = 'http://browser.test';
const CHECK = '<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt={}</script></html>';
/**
 * A browser service that renders the page it is asked for, at the address `render` gives, and a site
 * that Cloudflare checks without a browser. The browser step sends its requests through the adapter's
 * fetcher. Each has an address of its own: what one refuses doesn't rest the page for another.
 */
let services = 0;
const browser = (render: (url: string) => { url?: string; html: string }) => {
  const service = `${SERVICE}/${services += 1}`;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (!String(url).startsWith(`${SERVICE}/`)) return new Response(CHECK, { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    const { url: address } = JSON.parse(String(init!.body)) as { url: string };
    const page = render(address);
    return Response.json({ tier: 2, statusCode: 200, url: page.url ?? address, html: page.html });
  });
  return { fetcher, service, trawl: new TrawlClient(service, fetcher) };
};
const carrier = (fetcher: typeof fetch, trawl: TrawlClient | null = null) =>
  adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl, browserExecutablePath: null });
/** The lookup of a number whose page the browser shows at `url`, the tracking page itself unless given. */
const lookup = (html: string, url?: string, number = DELIVERED) => {
  const { fetcher, trawl } = browser(() => ({ url, html }));
  return carrier(fetcher, trawl).track({ number });
};
const notFoundFor = (number: string) => `https://www.goglobalpost.com/tracking/#status=not_found&t=${number}`;
const partner = (name: string, href: string, number: string) => changed('in-transit', /<span class="finalMileTrackingCarrier">Canada Post<\/span>[\s\S]*?<\/a>/,
  `<span class="finalMileTrackingCarrier">${name}</span></div><div class="finalMileTrackingNumber"><div id='${IN_TRANSIT}-finalMile-tracking-id'><a target="_blank" href="${href}">${number}</a>`);

describe('GlobalPost adapter', () => {
  it('opens the tracking page for the whole number once, in the browser service, through the supplied transport', async () => {
    const { fetcher, service, trawl } = browser(() => ({ html: fixture('in-transit') }));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new GlobalpostTracker({ fetcher, recorder, trawl }).fetch(' gppizz 9900-000025 us '))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${service}/scrape`);
    expect(JSON.parse(String(init!.body))).toMatchObject({ url: `https://www.goglobalpost.com/track-detail/#t=${IN_TRANSIT}`, skipHttp: true,
      contentWaitForSelector: '.single-tracking-container, .trackingErrorSectionShow' });
    expect(globalpostTrackingUrl(' gppizz 9900-000025 us ')).toBe(`https://www.goglobalpost.com/track-detail/#t=${IN_TRANSIT}`);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'globalpost', step: 'trawl', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the page as the browser renders it from GlobalPost\'s API, without the templates it keeps', () => {
    const result = parseGlobalpost(fixture('rendered'), RENDERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-09-25T14:13:00', service_name: 'GlobalPost Standard', destination_country: 'PH', delivery_carrier: 'phlpost',
      delivery_tracking_number: 'ZZ123456785US' });
    expect(result.events).toHaveLength(16);
    expect(clocks(result).slice(0, 3)).toEqual([['2026-09-25T14:13:00', 'Delivered', 'PH'], ['2026-09-25T07:08:00', 'In-Transit', null],
      ['2026-09-22T07:08:00', 'Cleared Customs', 'PH']]);
    expect(clocks(result)).toContainEqual(['2026-09-15T07:25:00-05:00', 'Departed GlobalPost Facility', 'Sampleton IL']);
    expect(clocks(result).at(-1)).toEqual(['2026-09-02T11:43:00', 'Label Created', null]);
  });

  it('reads a wording beside its FAQ link alone, and passes over the row saying no more scans are expected', () => {
    const page = fixture('rendered');
    const faq = page.replace('<span data-gp="description">Cleared Customs</span>',
      '<span data-gp="description">Cleared Customs</span> <a href="/faqs/" class="faq-icon" data-gp="faq"><span class="custom-tooltip">Tracking updates may take time.</span></a>');
    expect(faq).not.toBe(page);
    expect(clocks(parseGlobalpost(faq, RENDERED))[2]).toEqual(['2026-09-22T07:08:00', 'Cleared Customs', 'PH']);
    const history = '<div class="single-view-tracking-details-container delivered" data-gp="history">';
    const noFurther = `<div class="trackingEvents-day-wrapper"><div class="trackingEvents-timestamp-header" role="button" tabindex="0"><div data-gp="day-label"></div></div>`
      + '<div class="trackingEvents-timestamp-wrapper"><div class="trackingEvents-timeline-row"><div class="trackingEvents-timeline">'
      + '<div class="trackingEvents-content timestamp left" data-gp="time"></div><div class="trackingEvents-right"><div class="trackingEvents-content right">'
      + '<div class="eventDescription"><span data-gp="description">No Further Tracking Updates Expected</span></div></div></div></div></div></div></div>';
    expect(page).toContain(history);
    const ended = parseGlobalpost(page.replace(history, `${history}${noFurther}`), RENDERED);
    expect(ended.events).toHaveLength(16);
    expect(ended.last_status_text).toBe('Delivered');
    // Any other row without a day is a changed page.
    expect(() => parseGlobalpost(page.replace(history, `${history}${noFurther.replace('No Further Tracking Updates Expected', 'In Transit')}`), RENDERED))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a page still asking for the shipment as inconclusive', () => {
    const page = fixture('rendered');
    const results = page.indexOf('<div style="" data-gp="results">');
    expect(() => parseGlobalpost(`${page.slice(0, results)}</div></body></html>`, RENDERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'GlobalPost had not shown the shipment yet' }));
  });

  it('reads a delivered parcel newest first and hands it to Royal Mail', () => {
    const result = parseGlobalpost(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-06T11:36:00', expected_delivery: null,
      service_name: 'GlobalPost Standard', destination_country: 'GB', delivery_carrier: 'royal-mail', delivery_tracking_number: 'ZZ123456785GB' });
    // The delivery abroad keeps its wall clock, so no delivery time comes from an earlier scan's.
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      // The delivering post's scans come without a place.
      ['2026-03-06T11:36:00', 'Delivered', null, 'delivered'],
      ['2026-03-06T08:57:00', 'Out for Delivery', null, 'out_for_delivery'],
      ['2026-03-05T17:11:00', 'In Transit', null, 'in_transit'],
      // "Not Available" is no place.
      ['2026-03-04T20:59:00', 'Arrived in Destination Country', null, 'in_transit'],
      // Twelve past midnight, at a processing center on California's clock.
      ['2026-02-27T00:05:00-08:00', 'Departed GlobalPost Facility', 'Sampleton CA', 'in_transit'],
      // The repeated scan is kept once.
      ['2026-02-26T12:04:00-08:00', 'Arrived at GlobalPost Facility', 'Sampleton CA', 'accepted'],
      // The shipper's ZIP code is no place.
      ['2026-02-24T18:57:00', 'Data Received', null, 'registered'],
      ['2026-02-24T17:14:00', 'Label Created', null, 'registered'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && Boolean(event.time) !== Boolean(event.local_time))).toBe(true);
    expect(deliveryHandoff('globalpost', DELIVERED, normalizeCarrierResult(result)))
      .toEqual({ carrier: 'royal-mail', number: 'ZZ123456785GB', basis: 'partner' });
  });

  it('reads a parcel through customs and hands it to Canada Post', () => {
    const result = parseGlobalpost(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In Transit',
      last_update_local: '2026-06-04T23:02:00', service_name: 'GlobalPost Plus', destination_country: 'CA',
      delivery_carrier: 'canada-post', delivery_tracking_number: 'LZ123456785US' });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2026-06-04T23:02:00', 'In Transit', 'SAMPLEVILLE', 'in_transit'],
      ['2026-06-04T20:02:00', 'Arrived at Partner Facility', null, 'in_transit'],
      ['2026-06-04T16:56:00', 'In Customs', 'CA', 'customs'],
      ['2026-06-03T08:02:00-05:00', 'Departed GlobalPost Facility', 'Sampleburg IL', 'in_transit'],
      // Customs let the parcel go on.
      ['2026-06-03T06:51:00', 'Cleared Customs', null, 'in_transit'],
      // USPS's scans at towns that could be in Illinois or in Israel keep their wall clocks.
      ['2026-06-03T05:24:00', 'Departed Partner Facility', 'SAMPLE IL INTERNATI', 'in_transit'],
      ['2026-06-03T05:00:00', 'Arrived at Partner Facility', 'SAMPLE IL INTERNATI', 'in_transit'],
      ['2026-06-02T06:49:00', 'Arrived at Partner Facility', 'ISC SAMPLE IL (USPS', 'in_transit'],
      ['2026-06-02T06:49:00', 'In Customs', null, 'customs'],
      // A facility's place loses the cut-off ZIP code after it; written with a comma, it keeps its wall clock.
      ['2026-06-01T10:56:00', 'Arrived at GlobalPost Facility', 'Sampleburg, IL', 'in_transit'],
      ['2026-05-31T21:22:00', 'In-Transit', null, 'in_transit'],
      ['2026-05-30T10:39:00', 'In Transit', 'SAMPLE STREAM,IL', 'in_transit'],
      ['2026-05-29T08:33:00', 'Departed Partner Facility', 'SAMPLE IL DISTRIBUT', 'in_transit'],
      ['2026-05-21T19:36:00', 'Arrived at Partner Facility', 'SAMPLETOWN,IL', 'in_transit'],
      ['2026-05-20T16:27:00', 'Data Received', null, 'registered'],
      ['2026-05-20T14:35:00', 'Label Created', null, 'registered'],
    ]);
    expect(deliveryHandoff('globalpost', IN_TRANSIT, normalizeCarrierResult(result)))
      .toEqual({ carrier: 'canada-post', number: 'LZ123456785US', basis: 'partner' });
  });

  it('dates USPS\'s scans on the way out, and a processing center\'s, on their state\'s clock', () => {
    const result = parseGlobalpost(illinois(), IN_TRANSIT);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-06-04T23:02:00' });
    expect(clocks(result)).toEqual([
      // Canada Post's scans name no province.
      ['2026-06-04T23:02:00', 'In Transit', 'SAMPLEVILLE'],
      ['2026-06-04T20:02:00', 'Arrived at Partner Facility', null],
      ['2026-06-04T16:56:00', 'In Customs', 'CA'],
      ['2026-06-03T08:02:00-05:00', 'Departed GlobalPost Facility', 'Sampleburg IL'],
      ['2026-06-03T06:51:00', 'Cleared Customs', null],
      // USPS's exchange office, named by its facility, before and after GlobalPost's last scan.
      ['2026-06-03T05:24:00-05:00', 'Departed Partner Facility', 'CHICAGO IL INTERNATI'],
      ['2026-06-03T05:00:00-05:00', 'Arrived at Partner Facility', 'CHICAGO IL INTERNATI'],
      ['2026-06-02T06:49:00-05:00', 'Arrived at Partner Facility', 'ISC CHICAGO IL (USPS'],
      ['2026-06-02T06:49:00', 'In Customs', null],
      ['2026-06-01T10:56:00', 'Arrived at GlobalPost Facility', 'Sampleburg, IL'],
      // GlobalPost's own row in transit names no place.
      ['2026-05-31T21:22:00', 'In-Transit', null],
      // USPS's scans on the way to GlobalPost, by town and by facility.
      ['2026-05-30T10:39:00-05:00', 'In Transit', 'CAROL STREAM,IL'],
      ['2026-05-29T08:33:00-05:00', 'Departed Partner Facility', 'CHICAGO IL DISTRIBUT'],
      ['2026-05-21T19:36:00-05:00', 'Arrived at Partner Facility', 'CHICAGO,IL'],
      ['2026-05-20T16:27:00', 'Data Received', null],
      ['2026-05-20T14:35:00', 'Label Created', null],
    ]);
    // A town written as USPS writes it, once GlobalPost has the parcel, could be abroad.
    const abroad = parseGlobalpost(illinois().replace('SAMPLEVILLE', 'SAMPLEVILLE,CA'), IN_TRANSIT);
    expect(abroad.events![0]).toMatchObject({ local_time: '2026-06-04T23:02:00', location: 'SAMPLEVILLE,CA' });
    expect(abroad.events![0]).not.toHaveProperty('time');
    // Without GlobalPost's scans, the parcel is GlobalPost's once customs scans it.
    const unscanned = parseGlobalpost(illinois().replace('SAMPLEVILLE', 'SAMPLEVILLE,CA').replace(/(?:Arrived at|Departed) GlobalPost Facility/g, 'Synthetic Note'), IN_TRANSIT);
    expect(unscanned.events!.filter((event) => event.time).map((event) => event.location)).toEqual([
      'CHICAGO IL INTERNATI', 'CHICAGO IL INTERNATI', 'ISC CHICAGO IL (USPS', 'CAROL STREAM,IL', 'CHICAGO IL DISTRIBUT', 'CHICAGO,IL']);
  });

  it("reads the scans at a facility Asendia runs as UTC, as its own feed has them", () => {
    const at = (place: string) => parseGlobalpost(illinois().replace(/Sampleburg, IL(?: \d+)?/g, place), IN_TRANSIT).events!
      .find((event) => event.description === 'Arrived at GlobalPost Facility');
    expect(at('Des Plaines, IL')).toMatchObject({ time: '2026-06-01T10:56:00Z', location: 'Des Plaines, IL' });
    expect(at('Bell, CA')).toMatchObject({ time: '2026-06-01T10:56:00Z' });
    expect(at('Sampleburg, IL')).toMatchObject({ local_time: '2026-06-01T10:56:00' });
  });

  it('follows the newest scan\'s instant with the last update, and keeps the wall clock of one without', () => {
    const read = (html: string, number: string) => {
      const { current_stage, last_status_text, last_update, last_update_local } = parseGlobalpost(html, number);
      return { current_stage, last_status_text, last_update, last_update_local };
    };
    // USPS on the way to GlobalPost, its exchange office before the facility's departure, and the facility.
    expect(read(asOf(illinois(), 'May 30, 2026'), IN_TRANSIT)).toEqual({ current_stage: 'in_transit', last_status_text: 'In Transit',
      last_update: '2026-05-30T10:39:00-05:00', last_update_local: undefined });
    expect(read(asOf(illinois(), 'Jun 2, 2026'), IN_TRANSIT)).toEqual({ current_stage: 'in_transit', last_status_text: 'Arrived at Partner Facility',
      last_update: '2026-06-02T06:49:00-05:00', last_update_local: undefined });
    expect(read(asOf(fixture('returned'), 'Jun 1, 2026'), RETURNED)).toEqual({ current_stage: 'accepted', last_status_text: 'Arrived at GlobalPost Facility',
      last_update: '2026-06-01T10:56:00-05:00', last_update_local: undefined });
    expect(read(asOf(fixture('delivered'), 'Feb 27, 2026'), DELIVERED)).toEqual({ current_stage: 'in_transit', last_status_text: 'Departed GlobalPost Facility',
      last_update: '2026-02-27T00:05:00-08:00', last_update_local: undefined });
    // GlobalPost's own row in transit, without a place, and a facility Asendia runs, which takes the parcel in
    // after that row: no step back to its acceptance.
    expect(read(asOf(illinois(), 'May 31, 2026'), IN_TRANSIT)).toMatchObject({ current_stage: 'in_transit', last_update: null,
      last_update_local: '2026-05-31T21:22:00' });
    expect(read(asOf(illinois(), 'Jun 1, 2026'), IN_TRANSIT)).toMatchObject({ current_stage: 'in_transit', last_update: null,
      last_update_local: '2026-06-01T10:56:00' });
  });

  it('keeps the wall clocks of scans whose place does not settle a zone', () => {
    const times = (html: string, number: string) => parseGlobalpost(html, number).events!.filter((event) => event.time).length;
    expect(times(fixture('delivered'), DELIVERED)).toBe(2);
    // A state with two clocks, for a processing center and for USPS.
    expect(times(fixture('delivered').replaceAll('Sampleton CA', 'Sampleton TX'), DELIVERED)).toBe(0);
    expect(times(asOf(illinois(), 'May 30, 2026').replace('CAROL STREAM,IL', 'SAMPLE CITY,TX').replace('CHICAGO IL DISTRIBUT', 'SAMPLE TX DISTRIBUT')
      .replace('CHICAGO,IL', 'SAMPLETON,KY'), IN_TRANSIT)).toBe(0);
    // A facility without its state, a place cut before the facility's kind, and a USPS-shaped registration.
    expect(times(fixture('delivered').replaceAll('Sampleton CA', 'Sampleton'), DELIVERED)).toBe(0);
    expect(times(asOf(illinois(), 'May 29, 2026').replace('CHICAGO IL DISTRIBUT', 'SAMPLE VILLAGE PA').replace('CHICAGO,IL', 'CHICAGO'), IN_TRANSIT)).toBe(0);
    expect(times(fixture('delivered').replaceAll('Sampleton CA', 'Sampleton').replace(/(Label Created\t+<\/div>)/, '$1<div class="city">SAMPLETON,OH</div>'), DELIVERED))
      .toBe(0);
    // Midnight sharp is where the page puts a day without its time.
    const day = parseGlobalpost(changed('delivered', '12:05 am', '12:00 am'), DELIVERED).events![4]!;
    expect(day).toMatchObject({ local_time: '2026-02-27', description: 'Departed GlobalPost Facility' });
    expect(day.time).toBeUndefined();
    // A clock the zone skips when summer time starts.
    const skipped = parseGlobalpost(fixture('delivered').replace(/<strong>Friday<\/strong>, Feb 27, 2026([\s\S]*?)12:05 am/,
      (_page, between: string) => `<strong>Sunday</strong>, Mar 8, 2026${between}2:05 am`), DELIVERED);
    expect(skipped.events![4]).toMatchObject({ local_time: '2026-03-08T02:05:00', description: 'Departed GlobalPost Facility' });
  });

  it('dates only a parcel sent from the United States, and not on its way back', () => {
    const times = (html: string, number: string) => parseGlobalpost(html, number).events!.filter((event) => event.time).map((event) => event.location);
    // From the United Kingdom, by its number or, on an older number, by its route.
    const british = DELIVERED.replace(/US$/, 'GB');
    expect(times(fixture('delivered').replaceAll(DELIVERED, british), british)).toEqual([]);
    const older = 'SDC000000000000017';
    expect(times(fixture('delivered').replaceAll(DELIVERED, older), older)).toEqual(['Sampleton CA', 'Sampleton CA']);
    expect(times(fixture('delivered').replaceAll(DELIVERED, older).replace('Senderville, OR, US', 'Senderville, ENG, GB'), older)).toEqual([]);
    // USPS's exchange office on the way back keeps its wall clock, after the attempt abroad.
    const back = parseGlobalpost(placed('returned', { 'SAMPLE IL INTERNATI': 'CHICAGO IL INTERNATI' }), RETURNED);
    expect(back.events!.filter((event) => event.time).map((event) => [event.time, event.description]))
      .toEqual([['2026-06-03T08:02:00-05:00', 'Departed GlobalPost Facility'], ['2026-06-01T10:56:00-05:00', 'Arrived at GlobalPost Facility']]);
    expect(back).toMatchObject({ current_stage: 'returned', last_update: null, last_update_local: '2026-08-06T13:43:00' });
  });

  it('gives the recipient\'s town and keeps no shipper town, ZIP code or progress rail', () => {
    for (const [name, number, address] of [['delivered', DELIVERED, 'Recipientford, SMP, GB'], ['in-transit', IN_TRANSIT, 'Recipientbrook, BC, CA'],
      ['returned', RETURNED, 'Recipientvale, BC, CA']] as const) {
      const { receiver_address, ...rest } = parseGlobalpost(fixture(name), number);
      expect(receiver_address, name).toBe(address);
      const text = JSON.stringify(rest);
      expect(text, name).not.toMatch(/Recipient|Senderville|Senderton|SMP|\b00000\b|\b6000\b|Ordered|Out For Delivery/);
    }
  });

  it('reads a delivery at the sender\'s town, after an attempt abroad, as the return it is', () => {
    const result = parseGlobalpost(fixture('returned'), RETURNED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update_local: '2026-08-06T13:43:00', destination_country: 'CA',
      delivery_carrier: 'canada-post', delivery_tracking_number: 'LZ000000014US' });
    expect(result.events!.map((event) => [event.description, event.location ?? null, event.stage])).toEqual([
      ['Delivered', 'SENDERTON', 'returned'],
      ['Arrived at Partner Facility', 'SENDERTON', 'in_transit'],
      ['Departed Partner Facility', 'SAMPLE IL INTERNATI', 'in_transit'],
      ['In Transit', 'SAMPLEPORT', 'in_transit'],
      ['In Customs', null, 'customs'],
      ['Arrived at Partner Facility', 'CA', 'in_transit'],
      ['Attempted Delivery', 'CA', 'failed_attempt'],
      ['Out for Delivery', 'CA', 'out_for_delivery'],
      ['In Customs', 'CA', 'customs'],
      ['Departed GlobalPost Facility', 'Sampleburg IL', 'in_transit'],
      ['Arrived at GlobalPost Facility', 'Sampleburg IL', 'accepted'],
      ['Label Created', null, 'registered'],
    ]);
    expect(result.events![0]).toMatchObject({ stage_source: 'carrier_map' });
    expect(deliveryHandoff('globalpost', RETURNED, normalizeCarrierResult(result)))
      .toEqual({ carrier: 'canada-post', number: 'LZ000000014US', basis: 'partner' });
  });

  it('keeps a delivery that the route does not place at the sender\'s town', () => {
    const stage = (html: string) => parseGlobalpost(html, RETURNED).current_stage;
    const delivered = (place: string) => changed('returned', /(Delivered\t+<\/div>\s*<div class="city">\s*)SENDERTON/, `$1${place}`);
    // At the recipient's town, at another town, with a ZIP code only or without a place.
    expect(stage(delivered('RECIPIENTVALE'))).toBe('delivered');
    expect(stage(delivered('Sampleport'))).toBe('delivered');
    expect(stage(delivered('00000'))).toBe('delivered');
    expect(stage(delivered('Senderton,IL'))).toBe('returned');
    expect(stage(delivered('Sénderton'))).toBe('returned');
    // A route within one country, a recipient in a town of the sender's name, or no route tells nothing.
    expect(stage(changed('returned', 'Recipientvale, BC, CA', 'Recipientvale, IL, US'))).toBe('delivered');
    expect(stage(changed('returned', 'Recipientvale, BC, CA', 'Senderton, ON, CA'))).toBe('delivered');
    expect(stage(changed('returned', 'Senderton, IL, US', ''))).toBe('delivered');
    expect(stage(changed('returned', 'Senderton, IL, US', 'IL, US, Senderton'))).toBe('delivered');
    // A second round abroad after an attempt is a delivery.
    expect(parseGlobalpost(changed('delivered', /Out for Delivery/, 'Attempted Delivery'), DELIVERED).current_stage).toBe('delivered');
  });

  it('names a final-mile partner only from a name the catalog knows and a link that agrees, and keeps its number', () => {
    const named = (name: string, href: string, number: string) => {
      const { delivery_carrier, delivery_tracking_number } = parseGlobalpost(partner(name, href, number), IN_TRANSIT);
      return { delivery_carrier, delivery_tracking_number };
    };
    expect(named('DHL Germany', 'https://www.dhl.com/de-en/home/tracking/tracking-parcel.html?submit=1&amp;tracking-id=ZZ123456785FR', 'ZZ123456785FR'))
      .toEqual({ delivery_carrier: 'dhl', delivery_tracking_number: 'ZZ123456785FR' });
    expect(named('DAI Post', 'https://daiglobaltrack.com/tracking.aspx?custtracknbr=00000000000000000017', '00000000000000000017'))
      .toEqual({ delivery_carrier: 'dai-post', delivery_tracking_number: '00000000000000000017' });
    // A courier the catalog does not know by that name keeps only its number.
    expect(named('Sample Courier', 'https://track.sample.invalid/?id=SC000000000017', 'SC000000000017'))
      .toEqual({ delivery_carrier: undefined, delivery_tracking_number: 'SC000000000017' });
    // A known name with another carrier's link names nobody.
    expect(named('Canada Post', 'https://www.royalmail.com/track-your-item#/tracking-results/ZZ123456785GB', 'ZZ123456785GB'))
      .toEqual({ delivery_carrier: undefined, delivery_tracking_number: 'ZZ123456785GB' });
    // A USPS routing barcode loses the recipient's ZIP code.
    expect(named('USPS', 'https://tools.usps.com/go/TrackConfirmAction?tLabels=420000009261290100130600000011', '420000009261290100130600000011'))
      .toEqual({ delivery_carrier: 'usps', delivery_tracking_number: '9261290100130600000011' });
    // GlobalPost's own number repeated there, or no number, hands nothing on.
    expect(named('Canada Post', 'https://www.canadapost-postescanada.ca/track-reperage/en#/details/X', IN_TRANSIT))
      .toEqual({ delivery_carrier: undefined, delivery_tracking_number: undefined });
    expect(named('Canada Post', 'https://www.canadapost-postescanada.ca/track-reperage/en', ''))
      .toEqual({ delivery_carrier: undefined, delivery_tracking_number: undefined });
    const before = changed('in-transit', /<div class="finalMiletrackingSection">[\s\S]*?<div class="copy-icon"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/, '');
    const unassigned = parseGlobalpost(before, IN_TRANSIT);
    expect(unassigned).not.toHaveProperty('delivery_carrier');
    expect(unassigned).not.toHaveProperty('delivery_tracking_number');
    expect(deliveryHandoff('globalpost', IN_TRANSIT, normalizeCarrierResult(unassigned))).toBeNull();
  });

  it('dates GLS\'s rows from its gateway on, for a parcel GLS\'s European network delivers, on GLS\'s clock', () => {
    const gls = (name: string, place: string) => parseGlobalpost(partner(name, '', '00000000017')
      .replace(/(In Customs\t+<\/div>\s*<div class="city">\s*)CA(\s*<\/div>)/, `$1${place}$2`), IN_TRANSIT);
    const italy = gls('GLS Italy', 'US ORD gateway');
    expect(italy.delivery_carrier).toBe('gls-it');
    expect(italy.events!.slice(0, 3).map(({ time, local_time, time_zone, time_zone_basis, location }) => [time, local_time, time_zone, time_zone_basis, location ?? null]))
      .toEqual([
        ['2026-06-04T23:02:00+02:00', '2026-06-04T23:02:00', 'Europe/Berlin', 'carrier', 'SAMPLEVILLE'],
        ['2026-06-04T20:02:00+02:00', '2026-06-04T20:02:00', 'Europe/Berlin', 'carrier', null],
        ['2026-06-04T16:56:00+02:00', '2026-06-04T16:56:00', 'Europe/Berlin', 'carrier', 'US ORD gateway'],
      ]);
    // The scans before the gateway keep their own clocks.
    expect(italy.events![3]).toMatchObject({ time: '2026-06-03T08:02:00-05:00', location: 'Sampleburg IL' });
    expect(italy.events![4]).not.toHaveProperty('time');
    expect(gls('GLS Italy', 'US ORD gateway west').events![2]).toMatchObject({ time_zone: 'Europe/Berlin' });
    // GLS's North American networks, another partner, or no gateway leave the wall clocks alone.
    for (const result of [gls('GLS US', 'US ORD gateway'), gls('Canada Post', 'US ORD gateway'), gls('GLS Italy', 'CA')]) {
      expect(result.events!.slice(0, 3).some((event) => event.time_zone)).toBe(false);
    }
  });

  it('does not step back to a registration listed after the parcel moved', () => {
    const late = parseGlobalpost(changed('delivered', /(<div class="eventDescription">\s*)Delivered/, '$1Data Received'), DELIVERED);
    expect(late.events![0]).toMatchObject({ description: 'Data Received', stage: 'registered' });
    expect(late).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Data Received', last_update_local: '2026-03-06T11:36:00' });
  });

  it('stages a wording it does not know through the shared rules, or leaves it unstaged', () => {
    const worded = parseGlobalpost(changed('in-transit', /In Transit(\t+<\/div>\s*<div class="city">\s*SAMPLEVILLE)/, 'Available for Pickup$1'), IN_TRANSIT);
    expect(worded).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Available for Pickup' });
    expect(worded.events![0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: expect.not.stringMatching(/^carrier_map$/) });
    const unstaged = parseGlobalpost(changed('in-transit', /In Transit(\t+<\/div>\s*<div class="city">\s*SAMPLEVILLE)/, 'Synthetic Note$1'), IN_TRANSIT);
    expect(unstaged).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Synthetic Note' });
    expect(unstaged.events![0]).not.toHaveProperty('stage');
  });

  it('leaves out a row that is only GlobalPost\'s internal flag', () => {
    const plain = parseGlobalpost(fixture('in-transit'), IN_TRANSIT);
    const flagged = parseGlobalpost(changed('in-transit', /In Transit(\t+<\/div>\s*<div class="city">\s*SAMPLEVILLE)/, 'Suppress$1'), IN_TRANSIT);
    expect(flagged.events).toEqual(plain.events!.slice(1));
    expect(flagged).toMatchObject({ current_stage: 'in_transit', last_status_text: plain.events![1]!.description });
  });

  it('binds the page to the whole number it echoes', () => {
    expect(() => parseGlobalpost(fixture('delivered'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'GlobalPost answered for another number' }));
    const other = changed('delivered', `<div id="${DELIVERED}-global-post-tracking-id">\n\t\t\t\t\t\t\t\t\t\t${DELIVERED}`,
      `<div id="${DELIVERED}-global-post-tracking-id">\n\t\t\t\t\t\t\t\t\t\t${UNKNOWN}`);
    expect(() => parseGlobalpost(other, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseGlobalpost(fixture('delivered'), DELIVERED.toLowerCase())).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads a page with several shipments as inconclusive and one without scans as no history', () => {
    const page = fixture('delivered');
    const start = page.indexOf('<div class="single-tracking-container');
    const card = page.slice(start, page.indexOf('<footer'));
    expect(() => parseGlobalpost(page.replace(card, `${card}${card}`), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'GlobalPost answered for several shipments' }));
    const list = page.indexOf("<div class='single-view-tracking-details-container'>");
    const empty = `${page.slice(0, list)}<div class='single-view-tracking-details-container'></div></div></div></div></body></html>`;
    expect(() => parseGlobalpost(empty, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('reads scans listed without their timestamp wrappers, as an older page did', () => {
    const bare = fixture('delivered').replace(/<div class="trackingEvents-timestamp-wrapper">/g, '<div>');
    expect(parseGlobalpost(bare, DELIVERED).events).toHaveLength(8);
  });

  it('rejects a changed page', () => {
    for (const html of [
      '<html><title>Track-Detail - GlobalPost</title><body>Enter tracking numbers</body></html>',
      changed('delivered', "<div class='single-view-tracking-details-container'>", "<div class='tracking-list'>"),
      changed('delivered', /<div class="trackingEvents-timeline-row">/g, '<div class="row">'),
      changed('delivered', 'Mar 6, 2026', '6 Mar 2026'),
      changed('delivered', 'Mar 6, 2026', 'Mar 7, 2026'),
      changed('delivered', 'Mar 6, 2026', 'Feb 30, 2026'),
      changed('delivered', 'Mar 6, 2026', 'Sept 6, 2026'),
      changed('delivered', '11:36 am', '11:36'),
      changed('delivered', '11:36 am', '13:36 pm'),
      changed('delivered', '11:36 am', '0:36 am'),
      changed('delivered', '11:36 am', '11:66 am'),
      changed('delivered', /Delivered(\t+<\/div>\s*<div class="city">)/, '$1'),
      changed('delivered', '<div class="trackingEvents-timestamp-header">', '<div class="day">'),
    ]) {
      expect(() => parseGlobalpost(html, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the search page’s notice the browser lands on as not found, and keeps other notices, a moved page, a bot check and a broken page apart', async () => {
    const search = '<html><title>Tracking - GlobalPost</title><body><div data-gp="error"></div></body></html>';
    await expect(lookup(search, notFoundFor(UNKNOWN), UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    // The site's server puts the notice in the query.
    await expect(lookup(search, `https://www.goglobalpost.com/tracking/?t=${UNKNOWN}&status=not_found`, UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(search, notFoundFor(DELIVERED), UNKNOWN))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'GlobalPost answered for another number' });
    await expect(lookup(search, `https://www.goglobalpost.com/tracking/#status=rate_limited&t=${UNKNOWN}`, UNKNOWN)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(search, `https://www.goglobalpost.com/tracking/#status=connection&t=${UNKNOWN}`, UNKNOWN))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'carrier_unavailable' });
    await expect(lookup(search, `https://www.goglobalpost.com/tracking/#status=error&t=${UNKNOWN}`, UNKNOWN)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(search, 'https://www.goglobalpost.com/tracking/')).rejects.toMatchObject({ kind: 'indeterminate' });
    // The page clears its address once it shows the notice, whose wording then answers for the one number asked.
    const LANDING = 'https://www.goglobalpost.com/tracking/';
    const notice = fixture('not-found');
    await expect(lookup(notice, LANDING, UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    // The page keeps the not-found wording while the notice is hidden.
    await expect(lookup(notice.replace(' class="trackingErrorSectionShow"', ''), LANDING, UNKNOWN))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'GlobalPost did not complete the lookup' });
    const shown = (heading: string, text: string) => notice.replace('>Invalid Tracking Number<', `>${heading}<`)
      .replace('>We couldn’t locate any details for the tracking number you entered.<', `>${text}<`);
    await expect(lookup(shown('Too Many Searches', 'You’ve made a lot of searches in a short time. Please wait a few minutes and try again.'), LANDING, UNKNOWN))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(shown('Tracking Unavailable', 'We’re having trouble retrieving tracking details right now. Please try again in a few minutes.'), LANDING, UNKNOWN))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'carrier_unavailable' });
    await expect(lookup(shown('Invalid Tracking Number', 'Please check your tracking number and try again. You can enter up to 35 tracking numbers separated by a space.'), LANDING, UNKNOWN))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'GlobalPost did not complete the lookup' });
    await expect(lookup(notice, `${LANDING}?status=error`, UNKNOWN)).rejects.toMatchObject({ kind: 'indeterminate', message: 'GlobalPost answered for another number' });
    await expect(lookup(notice, `${LANDING}#t=${DELIVERED}`, UNKNOWN)).rejects.toMatchObject({ kind: 'indeterminate', message: 'GlobalPost answered for another number' });
    await expect(lookup(search, 'https://www.goglobalpost.com/')).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(CHECK, 'https://www.goglobalpost.com/cdn-cgi/challenge-platform/')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(CHECK)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><body><div class="cf-turnstile" data-sitekey="synthetic"></div></body></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>GlobalPost</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it('calls Cloudflare\'s wall a challenge and leaves the page for a while after three in a row', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: 'Max tier reached without success',
      timings: [{ tier: 3, status: 'blocked', reason: 'challenge-persisted (Cloudflare access wall remained)' }] }, { status: 500 }));
    const trawl = new TrawlClient(`${SERVICE}/globalpost-refused`, fetcher);
    for (let lookup = 0; lookup < 5; lookup += 1) await expect(carrier(fetcher, trawl).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('needs the browser service, and sends nothing to the site Cloudflare checks without one', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: IN_TRANSIT })).rejects.toMatchObject({ kind: 'challenge', message: 'GlobalPost requires the browser tracking service' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses a page over its size limit', async () => {
    await expect(lookup(`<html>${'x'.repeat(2_000_001)}</html>`)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects numbers GlobalPost does not issue and pre-aborted lookups, without a request', async () => {
    const { fetcher, trawl } = browser(() => ({ html: fixture('in-transit') }));
    for (const number of ['GPSIZZ990000001US', 'GPSIZZ99000000170US', 'GPSIZZ9900000017CA', 'GP1IZZ9900000017US', 'SDC00000000000001',
      'ZZ123456785US', '9261290100130600000017', `GP${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher, trawl).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher, trawl).track({ number: IN_TRANSIT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeGlobalpostNumber('gppizz-9900-0000-25us')).toBe(IN_TRANSIT);
    expect(normalizeGlobalpostNumber('sdc 000000000000017')).toBe('SDC000000000000017');
  });

  it('keeps the browser service\'s own allowance inside the budget', async () => {
    const { fetcher, trawl } = browser(() => ({ html: fixture('in-transit') }));
    await expect(carrier(fetcher, trawl).track({ number: IN_TRANSIT }, { budgetMs: 10_000 })).rejects.toMatchObject({ kind: 'budget' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('routes a number filed under GlobalPost, or detected as one of its numbers, to the adapter', async () => {
    const { fetcher } = browser(() => ({ html: fixture('delivered') }));
    const tracker = createTracker({ fetcher, providers: [], env: {}, trawlUrl: SERVICE });
    await expect(tracker.track({ number: DELIVERED, carrier: 'globalpost' }))
      .resolves.toMatchObject({ carrier: 'globalpost', source: 'globalpost', result: { current_stage: 'delivered' } });
    await expect(tracker.track({ number: DELIVERED }))
      .resolves.toMatchObject({ carrier: 'globalpost', source: 'globalpost' });
    expect(fetcher.mock.calls.some(([, init]) => String(init?.body).includes(globalpostTrackingUrl(DELIVERED)))).toBe(true);
  });
});

describe('GlobalPost numbers', () => {
  it('accepts every public GlobalPost number, which its rule settles without recognition, and reads the tracker links', () => {
    const own = numbers.records.filter((record) => record.expect.carrier === 'globalpost');
    expect(own.length).toBeGreaterThan(0);
    for (const record of own) {
      expect(normalizeGlobalpostNumber(record.number), record.number).toBe(record.number);
      expect(detectCarrierMatch(record.number), record.number).toMatchObject({ carrier: 'globalpost', confidence: 'high' });
      expect(recognitionCandidates(record.number), record.number).toEqual([]);
    }
    // The older SDC layout is GlobalPost's too, though no rule claims it; a USPS label it shows is not.
    const older = numbers.records.filter((record) => record.number.startsWith('SDC'));
    const postal = numbers.records.filter((record) => record.expect.carrier === 'usps');
    expect(older.length && postal.length).toBeTruthy();
    for (const { number } of older) expect(normalizeGlobalpostNumber(number), number).toBe(number);
    for (const { number } of postal) expect(() => normalizeGlobalpostNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(parseTrackingInput(`https://www.goglobalpost.com/track-detail/?t=${DELIVERED}`)).toMatchObject({ trackingNumber: DELIVERED, carrier: 'globalpost' });
    // The tracking form puts the number in the fragment, beside a status once the search page answers.
    expect(parseTrackingInput(globalpostTrackingUrl(DELIVERED))).toMatchObject({ trackingNumber: DELIVERED, carrier: 'globalpost' });
    expect(parseTrackingInput(`https://www.goglobalpost.com/track-detail/#status=error&t=${DELIVERED}`)).toMatchObject({ trackingNumber: DELIVERED, carrier: 'globalpost' });
    expect(parseTrackingInput(`https://www.goglobalpost.com/track-detail/#t=${DELIVERED},${IN_TRANSIT}`)).toMatchObject({ trackingNumber: DELIVERED, carrier: 'globalpost' });
    expect(parseTrackingInput('https://www.goglobalpost.com/track-detail/#status=error')).not.toMatchObject({ carrier: 'globalpost' });
  });
});

describe('GlobalPost status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    expect(statuses.entries).toHaveLength(18);
    for (const entry of statuses.entries) {
      if (!('stage' in entry)) {
        expect(globalpostStage(entry.wording), entry.wording).toBeNull();
        expect(statusMapAnswer({ carrier: 'globalpost', description: entry.wording }), entry.wording).toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(statusMap.stage(null, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      expect(globalpostStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'globalpost', description: entry.wording }), entry.wording).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'globalpost', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    expect(globalpostStage('Synthetic note')).toBeNull();
  });
});
