import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { validateTemuShareUrl } from '../../core/catalog/urls.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient, type TrawlScrapeRequest } from '../../core/transport/trawl.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, sharedPageUrl } from './adapter.js';
import { isMaskOf, parseTemuOrder } from './parser.js';
import { temuOrderStage } from './status.js';

// An archived public page of a Speedaf parcel to Nigeria, trimmed to its state; the page stars the number's middle.
const PAGE = readFileSync(new URL('./fixtures/out-for-delivery.html', import.meta.url), 'utf8');
const NUMBER = 'NG020000006117';
const LINK = 'https://share.temu.com/AbCdEf12345';
const RECORD = `192-${'0'.repeat(36)}`;
const LOCATION = `https://www.temu.com/bgst_share_express.html?_bg_fs=1&record_id=${RECORD}&locale_override=192~de~CHF&use_locale=1`;

/** A shared page as Temu writes it to a phone, with made-up steps. */
const phonePage = (parcel: Record<string, unknown>, store: Record<string, unknown> = {}) =>
  `<html><script>window.rawData=${JSON.stringify({ store: { lang: 'en', trackInfo: { is_valid: true, way_bill_sn: 'NG02******6117',
    provider_info: { provider_name: 'Speedaf' }, track_info_list: [], ...parcel }, ...store } })};document.dispatchEvent(new Event("rawData"))</script></html>`;
const row = (track_status: string, track_desc: string, operator_time: string) => ({ track_status, track_desc, track_style: 0, operator_time });
const PACKED = row('Order Placed', 'Your order has been packed and ready to be shipped out', 'April 30, 2026, 4:57 pm');
// The shared page as Temu gives it to an address it doubts: no state, and a frame with a puzzle.
const PUZZLE = '<html><title>Share tracking</title><script>window;</script><iframe src="/bgn_verification.html?type=iframe"></iframe></html>';
const SHIPPED = row('Order Shipped', 'Order Shipped', 'April 30, 2026, 5:22 pm');

/** The adapter with a short link that redirects and a browser service that answers with `html`. */
function tracker(html: string, { status = 200, location = LOCATION, linkStatus = 307 } = {}) {
  const scrapes: TrawlScrapeRequest[] = [];
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === LINK) {
      expect(init?.redirect).toBe('manual');
      return new Response(null, { status: linkStatus, headers: location ? { location } : {} });
    }
    scrapes.push(JSON.parse(String(init?.body)) as TrawlScrapeRequest);
    return Response.json({ url: scrapes.at(-1)!.url, html, cookies: [], userAgent: 'synthetic', tier: 3, statusCode: status });
  }) as unknown as typeof fetch;
  const run = adapter({ fetcher, env: {}, trawl: new TrawlClient('https://trawl.invalid', fetcher), browserExecutablePath: null, recorder: NOOP_RECORDER });
  return { run, scrapes, track: (trackingUrl: string | undefined = LINK) => run.track({ number: NUMBER, trackingUrl }) };
}

describe('Temu order tracking links', () => {
  it('keeps the short link of the Share tracking button, without anything after its code', () => {
    expect(validateTemuShareUrl(`${LINK}?_x_share_id=1#a`)).toBe(LINK);
    expect(normalizeCarrierInputs('temu-order', NUMBER, `${LINK}/`, '')).toMatchObject({ trackingUrl: LINK });
    expect(() => normalizeCarrierInputs('temu-order', NUMBER, '', '')).toThrow(TypeError);
    for (const invalid of [LINK.replace('https:', 'http:'), LINK.replace('share.temu.com', 'www.temu.com'), LINK.replace('share.', 'user@share.'),
      LINK.replace('.com', '.com:8443'), 'https://share.temu.com/', `${LINK}/more`, 'https://share.temu.com.example/AbCdEf12345', 'AbCdEf12345']) {
      expect(() => validateTemuShareUrl(invalid), invalid).toThrow(TypeError);
    }
  });

  it('opens only the shared tracking page, in English', () => {
    expect(new URL(sharedPageUrl(LOCATION)).searchParams.get('locale_override')).toBe('192~en~CHF');
    expect(new URL(sharedPageUrl(LOCATION)).searchParams.get('record_id')).toBe(RECORD);
    for (const other of ['https://www.temu.com', 'https://www.temu.com/goods.html?goods_id=1', LOCATION.replace('www.temu.com', 'temu.example'),
      LOCATION.replace(RECORD, ''), LOCATION.replace('https:', 'http:'), 'http://[']) {
      expect(() => sharedPageUrl(other), other).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'session_rejected' }));
    }
  });
});

describe('Temu shared tracking pages', () => {
  it("reads the parcel's steps from its shipping on, and the carrier that delivers it", () => {
    const result = parseTemuOrder(PAGE, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', delivery_carrier: 'speedaf',
      last_update: '2026-05-16T20:02:00Z', last_status_text: "Issue Parcel Reason【Recipient'S Phone Cannot Be Reached】" });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    const events = result.events!;
    expect(events).toHaveLength(21);
    expect(events.at(-1)).toEqual({ time: '2026-04-30T17:22:00Z', description: 'Order Shipped', provider_code: 'Order Shipped',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events.map((event) => event.stage)).toEqual(['failed_attempt', 'out_for_delivery', ...Array.from({ length: 14 }, () => 'in_transit'),
      'customs', 'in_transit', 'in_transit', 'in_transit', 'in_transit']);
    // The round names its courier. The scanning clerks and the person who shared the link stay out.
    expect(events[1]!.description).toMatch(/^【ONS-NORTH UNITY】scanned for delivery.*Courier B/);
    expect(result.courier_name).toBe('Courier B');
    expect(result).not.toHaveProperty('courier_phone');
    expect(viewerText(result)).not.toContain('Courier B');
    expect(JSON.stringify(result)).not.toMatch(/Clerk A|A Friend/);
  });

  it('names who signed for a delivery', () => {
    const result = parseTemuOrder(phonePage({ track_info_list: [
      row('Delivered', '【Parcel delivered】 and Received by【Sample Person】', 'May 17, 2026, 1:39 pm'), SHIPPED] }), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-05-17T13:39:00Z', signed_by: 'Sample Person',
      last_status_text: '【Parcel delivered】 and Received by【Sample Person】' });
    expect(viewerText(result)).not.toContain('Sample Person');
  });

  it('names the courier of the newest round, with the phone the scan gives, and not the one who collected the parcel', () => {
    const round = (courier: string, time: string) => row('Out for Delivery', `【Site A】scanned for delivery; The delivery courier is ${courier}.`, time);
    const read = (...rows: Record<string, unknown>[]) => parseTemuOrder(phonePage({ track_info_list: [...rows, SHIPPED] }), NUMBER);
    const result = read(round('【Ben Example】【0000000000】', 'May 17, 2026, 8:00 am'), round('【Cy Example】', 'May 16, 2026, 8:00 am'));
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Ben Example', courier_phone: '0000000000' });
    expect(viewerText(result)).not.toMatch(/Ben Example|0000000000/);
    for (const none of [read(round('【】', 'May 17, 2026, 8:00 am')),
      read(row('In Transit', 'Received in 【Site A】，Pick-Up Courier is【Dee Example】', 'May 16, 2026, 8:00 am')),
      // Back at a site after the round.
      read(row('In Transit', 'Arrived at 【Site A】', 'May 18, 2026, 8:00 am'), round('【Ben Example】', 'May 17, 2026, 8:00 am'))]) {
      expect(none).not.toHaveProperty('courier_name');
      expect(none).not.toHaveProperty('courier_phone');
    }
  });

  it('hands the parcel over to the carrier the page names, under the same number', () => {
    expect(deliveryHandoff('temu-order', NUMBER, parseTemuOrder(PAGE, NUMBER))).toEqual({ carrier: 'speedaf', number: NUMBER, basis: 'partner' });
    const unnamed = parseTemuOrder(phonePage({ provider_info: { provider_name: 'A Courier Nobody Knows' }, track_info_list: [SHIPPED] }), NUMBER);
    expect(unnamed).toMatchObject({ delivery_tracking_number: NUMBER });
    expect(unnamed).not.toHaveProperty('delivery_carrier');
  });

  it("reads a phone's page, whose keys are written the other way", () => {
    expect(parseTemuOrder(phonePage({ track_info_list: [row('In Transit', 'Picked up by customs clearance company', 'May 6, 2026, 1:39 pm'),
      row('In Transit', 'Flight departure', 'May 3, 2026, 5:57 pm'), SHIPPED, PACKED] }), NUMBER)).toMatchObject({
      current_stage: 'customs', delivery_carrier: 'speedaf',
      events: [{ time: '2026-05-06T13:39:00Z' }, { time: '2026-05-03T17:57:00Z' }, { time: '2026-04-30T17:22:00Z' }],
    });
  });

  it('keeps a parcel still at the shop registered, without a step of the shop as an event', () => {
    expect(parseTemuOrder(phonePage({ track_info_list: [PACKED] }), NUMBER)).toEqual({ status: 'pending', current_stage: 'registered',
      current_stage_source: 'carrier_map', last_status_text: 'Your order has been packed and ready to be shipped out', last_update: null,
      delivery_carrier: 'speedaf', events: [] });
  });

  it("reads the times on the zone the page's state names, and in UTC when it names none", () => {
    const at = (store: Record<string, unknown>) => parseTemuOrder(phonePage({ track_info_list: [SHIPPED] }, store), NUMBER).events![0]!.time;
    expect(at({})).toBe('2026-04-30T17:22:00Z');
    expect(at({ $timezone: 'Europe/Berlin' })).toBe('2026-04-30T15:22:00Z');
    expect(at({ localInfo: { timezone: 'America/New_York' } })).toBe('2026-04-30T21:22:00Z');
    expect(() => at({ $timezone: 'Somewhere' })).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("answers only for the parcel whose number fits the page's", () => {
    expect(isMaskOf('NG02******6117', NUMBER)).toBe(true);
    expect(isMaskOf('ng02***6117', NUMBER)).toBe(true);
    expect(isMaskOf(NUMBER, NUMBER)).toBe(true);
    for (const [masked, number] of [['NG02******6118', NUMBER], ['NG03******6117', NUMBER], ['******', NUMBER], ['***17', NUMBER], ['NG02**6117', 'NG026117']] as const) {
      expect(isMaskOf(masked, number), masked).toBe(false);
    }
    for (const page of [phonePage({ way_bill_sn: 'NG02******6118', track_info_list: [SHIPPED] }), phonePage({ way_bill_sn: '', track_info_list: [SHIPPED] })]) {
      expect(() => parseTemuOrder(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('tells a closed link, a bot check and a changed page apart', () => {
    const closed = '<script>window.rawData={"store":{"trackInfo":{"isValid":false}}};</script>';
    expect(() => parseTemuOrder(closed, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'session_rejected' }));
    for (const check of ['<script>var _0x4f21=["a"]</script>', PUZZLE]) {
      expect(() => parseTemuOrder(check, NUMBER), check).toThrow(expect.objectContaining({ kind: 'challenge' }));
    }
    for (const page of ['<html></html>', '<script>window.rawData={"store":</script>', '<script>window.rawData={"store":{}}</script>',
      phonePage({ track_info_list: null }), phonePage({ track_info_list: ['x'] }), phonePage({ track_info_list: [row('In Transit', 'Flight departure', '3 May')] })]) {
      expect(() => parseTemuOrder(page, NUMBER), page).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseTemuOrder(phonePage({}), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
});

describe('Temu step stages', () => {
  it("reads Temu's wording first, then a relayed scan's, then the heading it is filed under", () => {
    for (const [heading, wording, stage] of [
      ['In Transit', 'Package arrived at airport', 'in_transit'],
      ['In Transit', 'Picked up by customs clearance company', 'customs'],
      ['In Delivery', 'Issue Parcel Reason【Refused By The Recipient】', 'exception'],
      ['In Delivery', "Issue Parcel Reason【Recipient'S Phone Cannot Be Reached】", 'failed_attempt'],
      ['In Transit', 'Arrive at Distribution【DC Returned Goods】', 'in_transit'],
      ['Out for Delivery', '【A】scanned for delivery', 'out_for_delivery'],
      ['Delivered', 'Handed to the recipient', 'delivered'],
      ['In Delivery', 'Your parcel could not be delivered', 'failed_attempt'],
    ] as const) expect(temuOrderStage(heading, wording)?.stage, wording).toBe(stage);
    expect(temuOrderStage('Something new', 'Words nobody maps')).toBeNull();
    // A heading that agrees settles a relayed wording; one that doesn't leaves it to the shared rules.
    // Another authority's yes to an import is no wait at the customs; the carrier that fetches the parcel takes it in.
    expect(temuOrderStage('In Transit', 'Checked and approved by Partner Government Agency')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(temuOrderStage('In Transit', "Package has been received at the pickup carrier's warehouse."))
      .toEqual({ stage: 'accepted', source: 'carrier_map' });
    // The carrier's first scan, before the parcel departs.
    expect(temuOrderStage('In Transit', 'PICKED UP')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(temuOrderStage('In Transit', 'Pick-up was successful.')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    // The delivery carrier's waybill comes with its number.
    expect(temuOrderStage('In Transit', 'Waybill Generated for EX000000001')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(temuOrderStage('Delivered', 'Delivered, Mail Room.')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(temuOrderStage('In Transit', 'Delivered, Mail Room.')).toMatchObject({ stage: 'delivered', source: 'wording:language' });
  });
});

describe('Temu order lookups', () => {
  it('follows the short link once and opens its page in the browser, on a clock set to UTC', async () => {
    const { track, scrapes } = tracker(PAGE);
    await expect(track()).resolves.toMatchObject({ current_stage: 'failed_attempt', delivery_carrier: 'speedaf' });
    expect(scrapes).toHaveLength(1);
    expect(scrapes[0]).toMatchObject({ url: sharedPageUrl(LOCATION), skipHttp: true, maxTier: 3,
      cookies: [{ name: 'timezone', value: 'UTC', domain: '.temu.com', path: '/' }] });
  });

  it('opens the page through the proxy when Temu shows its puzzle, and starts there afterwards', async () => {
    const proxy = 'http://user:secret@proxy.invalid:8080';
    const read = async (refuse: (scrape: TrawlScrapeRequest) => boolean) => {
      const scrapes: TrawlScrapeRequest[] = [];
      const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input) === LINK) return new Response(null, { status: 307, headers: { location: LOCATION } });
        const scrape = JSON.parse(String(init?.body)) as TrawlScrapeRequest;
        scrapes.push(scrape);
        return Response.json({ url: scrape.url, html: refuse(scrape) ? PUZZLE : PAGE, cookies: [], userAgent: 'synthetic', tier: 3, statusCode: 200 });
      }) as unknown as typeof fetch;
      const run = adapter({ fetcher, env: { TEMU_ORDER_BROWSER_PROXY_URL: proxy }, trawl: new TrawlClient('https://rested.invalid', fetcher),
        browserExecutablePath: null, recorder: NOOP_RECORDER });
      const answer = await run.track({ number: NUMBER, trackingUrl: LINK }).catch((error: unknown) => error);
      return { answer, proxies: scrapes.map((scrape) => scrape.proxy) };
    };
    await expect(read(() => false)).resolves.toMatchObject({ answer: { delivery_carrier: 'speedaf' }, proxies: [undefined] });
    await expect(read((scrape) => !scrape.proxy)).resolves.toMatchObject({ answer: { delivery_carrier: 'speedaf' }, proxies: [undefined, proxy] });
    await expect(read((scrape) => !scrape.proxy)).resolves.toMatchObject({ answer: { delivery_carrier: 'speedaf' }, proxies: [proxy] });
    await expect(read(() => true)).resolves.toMatchObject({ answer: { kind: 'challenge' }, proxies: [proxy] });
    expect(() => adapter({ fetcher: fetch, env: { TEMU_ORDER_BROWSER_PROXY_URL: 'secret-value' }, trawl: null, browserExecutablePath: null,
      recorder: NOOP_RECORDER })).toThrow(/^(?!.*secret-value)/);
  });

  it('asks nothing without the link or the browser service', async () => {
    const { run } = tracker(PAGE);
    await expect((async () => run.track({ number: NUMBER }))()).rejects.toMatchObject({ kind: 'input_required' });
    const fetcher = vi.fn() as unknown as typeof fetch;
    const alone = adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
    await expect(alone.track({ number: NUMBER, trackingUrl: LINK })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('takes a link that leads elsewhere, or that Temu refuses, for no answer about the parcel', async () => {
    const elsewhere = tracker(PAGE, { location: 'https://www.temu.com' });
    await expect(elsewhere.track()).rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
    expect(elsewhere.scrapes).toHaveLength(0);
    await expect(tracker(PAGE, { linkStatus: 404, location: '' }).track()).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(PAGE, { linkStatus: 403, location: '' }).track()).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(PAGE, { linkStatus: 200, location: '' }).track()).rejects.toMatchObject({ kind: 'schema' });
    await expect(tracker(PAGE, { status: 403 }).track()).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('tries a lost connection once more, and keeps the link out of the error', async () => {
    let asked = 0;
    const fetcher = vi.fn(async () => { asked += 1; throw new TypeError(`fetch failed for ${LINK}`); }) as unknown as typeof fetch;
    const run = adapter({ fetcher, env: {}, trawl: new TrawlClient('https://trawl.invalid', fetcher), browserExecutablePath: null, recorder: NOOP_RECORDER });
    const failure: unknown = await run.track({ number: NUMBER, trackingUrl: LINK }).then(() => null, (error: unknown) => error);
    expect(asked).toBe(2);
    const told: string[] = [];
    for (let error = failure; error instanceof Error; error = error.cause) told.push(error.message);
    expect(told.length).toBeGreaterThan(0);
    expect(told.join(' ')).not.toContain('AbCdEf12345');
  });
});
