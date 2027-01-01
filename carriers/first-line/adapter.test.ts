import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, FIRST_LINE_PAGE, FirstLineTracker } from './adapter.js';
import { normalizeFirstLineNumber, parseFirstLine, parseFirstLinePage } from './parser.js';
import { firstLinePlace } from './place.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { scanTemplate } from '../../core/status/templates.js';
import { firstLineStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = '1ST00000000001';
const EXPORT = '1ST00000000002';
const UNKNOWN = '1ST00000000009';
const LOOKUP = 'query.php?meter=track_query&nonce=0000000000000000000000000000TEST&timestamp=1790000000&sign=0000000000000000000000000000000000000000';
const SESSION = 'PHPSESSID=0000000000000000000000abcd';
const TOKEN = 'tokenc=0000000000000000000000000000ef01';
// Long after every fixture's newest scan.
const READ_AT = Date.parse('2026-11-01T00:00:00Z');

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PAGE = text('page.html');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html;charset=UTF-8', ...init.headers } });
const page = (body = PAGE, cookies = [`${SESSION}; path=/`, `${TOKEN}; path=/`], status = 200) => new Response(body, { status,
  headers: [['Content-Type', 'text/html;charset=UTF-8'], ...cookies.map((cookie) => ['set-cookie', cookie] as [string, string])] });
/** A site that serves the tracking page, then `lookup` for the signed address. */
const site = (lookup: () => Response, opened: () => Response = () => page()) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url) === FIRST_LINE_PAGE ? opened() : lookup()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const BUSY = '服务器繁忙，请稍后再试';
const CLOUDFLARE = '<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt={}</script></html>';

describe('FIRST LINE HTTP adapter', () => {
  it('opens the tracking page, then posts the number to the address it signed with both session cookies', async () => {
    const fetcher = site(() => html(text('delivered.txt')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new FirstLineTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 1st 0000000 0001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[pageUrl, pageInit], [url, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(pageUrl).toBe(FIRST_LINE_PAGE);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(url).toBe(`http://www.firstline56.com/${LOOKUP}`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: `track_number=${DELIVERED}`, headers: {
      'User-Agent': 'SyntheticHost/1.0', Cookie: `${SESSION}; ${TOKEN}`, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: FIRST_LINE_PAGE } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'first-line', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates the Chinese leg on Beijing’s clock, keeps the destination’s wall clocks and postcodes, in the tracker’s order, each once', () => {
    const result = parseFirstLine(text('delivered.txt'), DELIVERED, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, Parcel Locker',
      last_update: null, last_update_local: '2026-03-17T15:30:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.location, event.description, event.stage, event.stage_source])).toEqual([
      ['2026-03-17T15:30:00', 'SAMPLE TOWN FL, 00001', 'Delivered, Parcel Locker', 'delivered', 'carrier_map'],
      ['2026-03-17T06:10:00', 'SAMPLE TOWN FL, 00001', 'Out for Delivery, Expected Delivery by 9:00pm', 'out_for_delivery', 'wording:language'],
      ['2026-03-15T21:04:00', 'EXAMPLE CITY FL DISTRIBUTION CENTER', 'Arrived at USPS Regional Facility', 'in_transit', 'wording:language'],
      ['2026-03-14T13:35:00', undefined, 'In Transit, Arriving Late', 'in_transit', 'wording:language'],
      ['2026-03-12T12:00:14', 'New York NY USA', 'Released from customs: customs cleared.', 'in_transit', 'wording:language'],
      ['2026-03-11T20:53:44', 'New York NY USA', 'Arrived at destination airport', 'in_transit', 'carrier_map'],
      ['2026-03-11T03:15:15+08:00', 'HK international airport', 'Customs clearance begins', 'customs', 'wording:language'],
      ['2026-03-10T08:16:37+08:00', 'SHENZHEN', 'Depart from facility to service provider', 'in_transit', 'carrier_map'],
      ['2026-03-09T16:15:29+08:00', 'SHENZHEN', 'Packaged', 'in_transit', 'carrier_map'],
      ['2026-03-09T13:12:28+08:00', 'SHENZHEN', 'Shipment arrived', 'accepted', 'carrier_map'],
      ['2026-03-09T04:24:59', undefined, 'Parcel information received', 'registered', 'carrier_map'],
      ['2026-03-09T01:30:00', 'SAMPLE HUB GA, 00002', 'Shipping Label Created, USPS Awaiting Item', 'registered', 'wording:language'],
    ]);
    // The United States' clocks, and a row with no place that is not the shipper's order data, are not given an offset.
    expect(result.events!.filter((event) => event.local_time).map((event) => event.location ?? null))
      .toEqual(['SAMPLE TOWN FL, 00001', 'SAMPLE TOWN FL, 00001', 'EXAMPLE CITY FL DISTRIBUTION CENTER', null, 'New York NY USA', 'New York NY USA', null, 'SAMPLE HUB GA, 00002']);
    expect(JSON.stringify(result)).not.toMatch(/&nbsp;/);
  });

  it('names a US partner’s town and state once where the tracker repeats them, the postcode as its own part', () => {
    for (const [cell, place] of [
      ['Sample Park, IL, Sample Park IL 00000', 'Sample Park, IL, 00000'], ['Sample Park, IL IL 00000', 'Sample Park, IL, 00000'],
      ['Sample Park, IL, Sample Park IL', 'Sample Park, IL'], ['Sample Park, IL', 'Sample Park, IL'],
      ['Sample Park, IL, Other Town IL', 'Sample Park, IL, Other Town IL'], ['Sample Park, IL, Sample Park WI', 'Sample Park, IL, Sample Park WI'],
      ['New York NY USA', 'New York NY USA'], ['SAMPLE TOWN FL 00000', 'SAMPLE TOWN FL, 00000'], ['SAMPLE TOWN FL, 00000', 'SAMPLE TOWN FL, 00000'],
      ['SAMPLE TOWN, MI 00000 MI', 'SAMPLE TOWN, MI, 00000'], ['SAMPLE TOWN, MI 00000-0000 MI', 'SAMPLE TOWN, MI, 00000-0000'],
      ['SAMPLE TOWN, MI 00000 WI', 'SAMPLE TOWN, MI 00000 WI'], ['LC', ''], ['LGG', 'LGG'], ['000000', ''], ['company', ''], ['00000', '00000'],
    ] as const) expect(firstLinePlace(cell), cell).toBe(place);
    // The row stored with them said twice is taken over by the scan that names them once, and only that row.
    const policy = sameInstantIdentityPolicy('first-line', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'Loaded on Vehicle', location: 'Sample Park, IL', providerCode: '' };
    expect(policy?.matches?.({ ...scan, location: '' }, { ...scan, location: 'LC' })).toBe(true);
    expect(policy?.matches?.({ ...scan, location: '' }, { ...scan, location: '000000' })).toBe(true);
    expect(policy?.matches?.({ ...scan, location: '' }, { ...scan, location: 'company' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'Sample Park, IL IL' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'Sample Park, IL, Sample Park IL' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'Sample Park, IL 00000 IL' })).toBe(true);
    expect(policy?.matches?.({ ...scan, location: 'Sample Park, IL, 00000' }, { ...scan, location: 'Sample Park, IL IL' })).toBe(true);
    for (const stored of [{ ...scan, location: 'Other Town, IL IL' }, { ...scan, description: 'Departed GOFO Regional Hub', location: 'Sample Park, IL IL' }, scan]) {
      expect(policy?.matches?.(scan, stored), JSON.stringify(stored)).toBe(false);
    }
  });

  it('reads the delivery a relayed round promises on its own day while the parcel is on it', () => {
    // On the round: the delivery row is not in yet.
    const onRound = (wording = 'Out for Delivery, Expected Delivery by 9:00pm') => parseFirstLine(text('delivered.txt')
      .replace(/<li>2026-03-17 15:30:00.*?<\/li>/, '').replace('Out for Delivery, Expected Delivery by 9:00pm', wording), DELIVERED, READ_AT);
    expect(onRound()).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-17' });
    expect(onRound('Out for Delivery, Expected Delivery Between 11:15am and 1:15pm').expected_delivery).toBe('2026-03-17 11:15–13:15');
    expect(onRound('Out for Delivery').expected_delivery).toBeNull();
  });

  it('reads a parcel the last mile brought to a parcel shop as waiting there', () => {
    const cell = '&nbsp;'.repeat(6);
    const rows = (...scans: [string, string, string][]) => parseFirstLine(text('delivered.txt').replace(/(<ul[^>]*>).*(<\/ul>)/s,
      (_all, open: string, close: string) => open + scans.map((scan) => `<li>${scan.join(cell)}</li>`).join('') + close), DELIVERED, READ_AT);
    const round: [string, string, string][] = [['2026-03-17 08:13:05', 'Depot', 'ARRIVED AT PICKUP POINT'], ['2026-03-17 07:10:39', 'Depot', 'Out for delivery'],
      ['2026-03-16 22:28:53', 'Depot', 'Received at local depot']];
    const waiting = rows(['2026-03-17 08:14:24', 'Paketshop', 'Received at local depot'], ...round);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(waiting.events!.map((event) => [event.provider_code, event.stage])).toEqual([
      ['PAKETSHOP', 'ready_for_pickup'], [undefined, 'ready_for_pickup'], [undefined, 'out_for_delivery'], [undefined, 'in_transit']]);
    // Only the shop's receipt takes its stage from the place: a delivery there is the recipient's collection.
    expect(rows(['2026-03-18 10:00:00', 'Paketshop', 'Delivered'], ...round).events![0]).toMatchObject({ stage: 'delivered' });
    expect(rows(['2026-03-18 10:00:00', 'Paketshop', 'Delivered'], ...round).events![0]).not.toHaveProperty('provider_code');
    const scan = { description: 'Received at local depot', stage: 'ready_for_pickup' };
    expect(scanTemplate('first-line', { ...scan, providerCode: 'PAKETSHOP' })?.id).toBe('ready_at_shop');
    expect(scanTemplate('first-line', { ...scan, stage: 'in_transit' })?.id).toBe('arrived_delivery_depot');
  });

  it('tells the owner where the partner left the parcel', () => {
    const delivered = (wording: string) => normalizeCarrierResult(parseFirstLine(text('delivered.txt').replaceAll('Delivered, Parcel Locker', wording), DELIVERED, READ_AT));
    expect(delivered('Delivered, Parcel Locker').delivery_note).toBe('Parcel Locker');
    expect(delivered('Delivered. Position: Front Door').delivery_note).toBe('Front Door');
    const yard = delivered('Delivered, Door/Yard. For delivery issues & tracking support, contact GOFO at +1 000 000-0000');
    expect(yard.delivery_note).toBe('Door/Yard');
    expect(viewerText(yard)).not.toContain('Door/Yard');
    for (const wording of ['Delivered', 'Delivered, To Original Sender', 'Delivered, Individual Picked Up at Post Office']) {
      expect(delivered(wording), wording).not.toHaveProperty('delivery_note');
    }
  });

  it('reads USPS’s rows, and the way back to the sender after USPS returns the parcel as the return', () => {
    const li = (clock: string, place: string, wording: string) => `<li>${clock}${'&nbsp;'.repeat(6)}${place} ${'&nbsp;'.repeat(6)}${wording}</li>`;
    // Newest first: the address is insufficient after the round, USPS returns the parcel and carries it back.
    const returned = text('delivered.txt').replace(/<li>2026-03-17 15:30:00.*?<\/li>/, [
      li('2026-03-19 03:24:00', 'EXAMPLE CITY FL DISTRIBUTION CENTER', 'Departed USPS Facility'),
      li('2026-03-18 13:51:00', 'SAMPLE TOWN FL 00001', 'Return to Sender Processed'),
      li('2026-03-17 13:39:43', 'SAMPLE TOWN FL 00001', 'Returned to Sender'),
      li('2026-03-17 13:37:07', 'SAMPLE TOWN FL 00001', 'Insufficient Address'),
    ].join(''));
    const result = parseFirstLine(returned, DELIVERED, READ_AT);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', expected_delivery: null });
    expect(result.events!.slice(0, 6).map((event) => [event.description, event.stage, event.provider_leg])).toEqual([
      ['Departed USPS Facility', 'exception', 'return'], ['Return to Sender Processed', 'exception', 'return'],
      ['Returned to Sender', 'exception', 'return'], ['Insufficient Address', 'failed_attempt', undefined],
      ['Out for Delivery, Expected Delivery by 9:00pm', 'out_for_delivery', undefined],
      ['Arrived at USPS Regional Facility', 'in_transit', undefined],
    ]);
    const home = parseFirstLine(returned.replace('Departed USPS Facility', 'Delivered, To Original Sender'), DELIVERED, READ_AT);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(home.events![0]).toMatchObject({ description: 'Returned to the sender', stage: 'returned', provider_leg: 'return' });
    for (const [wording, stage] of [['Accepted at USPS Facility', 'in_transit'], ['Arrived at USPS Facility', 'in_transit'],
      ['Scanned online', 'in_transit'], ['Departed USPS Facility', 'in_transit'], ['Arrived at Post Office', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description: wording })).toEqual({ kind: 'mapped', stage });
    }
  });

  it('reads a parcel at the Shenzhen warehouse after its export declaration as in transit', () => {
    const result = parseFirstLine(text('export.txt'), EXPORT, READ_AT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Export customs declaration completed', last_update: '2026-10-20T16:49:53+08:00' });
    expect(result.last_update_local).toBeUndefined();
    // 17TRACK's copies of these rows have the same instants, the shipper's order data, which names no place, too.
    expect(result.events!.map((event) => [event.description, event.stage, event.time])).toEqual([
      ['Export customs declaration completed', 'in_transit', '2026-10-20T16:49:53+08:00'], ['Leaving Scan', 'in_transit', '2026-10-18T06:01:58+08:00'],
      ['Packaged', 'in_transit', '2026-10-18T02:33:12+08:00'], ['Barcode scanning', 'accepted', '2026-10-17T22:48:17+08:00'],
      ['Forecast has been received', 'registered', '2026-10-15T16:12:28+08:00'],
    ]);
  });

  it('reads the line’s own warehouse before the Shenzhen warehouse’s first scan, on Beijing’s clock and without a place', () => {
    const li = (clock: string, place: string, wording: string) => `<li>${clock}${'&nbsp;'.repeat(6)}${place} ${'&nbsp;'.repeat(6)}${wording}</li>`;
    const rows = [li('2026-10-16 09:20:30', 'company', 'Warehouse ontbound'), li('2026-10-16 09:20:30', 'company', 'Warehouse inbound'),
      li('2026-10-15 16:20:30', '', 'Shipment information received')].join('');
    const result = parseFirstLine(text('export.txt').replace(/<ul([^>]*)>.*?<\/ul>/s, `<ul$1>${rows}</ul>`), EXPORT, READ_AT);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-10-16T09:20:30+08:00' });
    expect(result.events!.map(({ description, stage, stage_source, time, location }) => [description, stage, stage_source, time, location])).toEqual([
      ['Warehouse ontbound', 'in_transit', 'carrier_map', '2026-10-16T09:20:30+08:00', undefined],
      ['Warehouse inbound', 'accepted', 'carrier_map', '2026-10-16T09:20:30+08:00', undefined],
      ['Shipment information received', 'registered', 'carrier_map', '2026-10-15T16:20:30+08:00', undefined],
    ]);
  });

  it('holds back a row dated after the read on China’s clock, the latest it can be on', () => {
    // 16:49:53 in Shenzhen is 08:49:53 UTC.
    const rows = parseFirstLine(text('export.txt'), EXPORT, Date.parse('2026-10-20T08:41:30Z')).events!;
    expect(rows[0]).toMatchObject({ description: 'Leaving Scan' });
    expect(parseFirstLine(text('export.txt'), EXPORT, Date.parse('2026-10-20T08:49:53Z')).events![0]).toMatchObject({ description: 'Export customs declaration completed' });
    expect(() => parseFirstLine(text('export.txt'), EXPORT, Date.parse('2026-10-15T00:00:00Z'))).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads the tracker’s notice as no answer about the waybill, which another forwarder may hold, and a refused session as nothing', async () => {
    expect(() => parseFirstLine(text('not-found.txt'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    await expect(carrier(site(() => html(text('not-found.txt')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(() => parseFirstLine(text('not-found.txt').replace('未找到此单号信息', '系统繁忙'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    await expect(carrier(site(() => html(text('refused.txt')))).track({ number: DELIVERED }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
    expect(() => parseFirstLine('error{FGF}系统繁忙', DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps only a reply for the waybill asked for', () => {
    expect(() => parseFirstLine(text('delivered.txt'), EXPORT, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'FIRST LINE did not answer for the number once' }));
    const twice = text('delivered.txt').replace(/^ok\{FGF\}(.*)$/s, (_all, list: string) => `ok{FGF}${list}${list.slice(list.indexOf('<div class="track_list">'))}`);
    expect(() => parseFirstLine(twice, DELIVERED, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a changed reply', () => {
    const delivered = text('delivered.txt');
    for (const [index, body] of [
      '',
      '<html><body>Sample maintenance page</body></html>',
      delivered.replace('ok{FGF}', 'done{FGF}'),
      delivered.replaceAll('<div class="track_list">', '<div class="list">'),
      delivered.replace('2026-03-17 15:30:00&nbsp;', '17/03/2026 15:30&nbsp;'),
      delivered.replace('2026-03-17 15:30:00&nbsp;', '2026-03-17 24:00:00&nbsp;'),
      delivered.replace('2026-03-17 15:30:00&nbsp;', '2026-02-30 15:30:00&nbsp;'),
      delivered.replace('&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Delivered', ' Delivered'),
      delivered.replace(/(<ul[^>]*>)(.*?)(<\/ul>)/s, (_all, open: string, rows: string, close: string) => open + rows.repeat(40) + close),
    ].entries()) {
      expect(() => parseFirstLine(body, DELIVERED, READ_AT), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseFirstLine(CLOUDFLARE, DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    // A listed waybill without scans or a notice is not settled.
    expect(() => parseFirstLine(delivered.replace(/<ul[^>]*>.*<\/ul>/s, ''), DELIVERED, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('needs the lookup address the page signed', () => {
    expect(parseFirstLinePage(PAGE)).toBe(LOOKUP);
    for (const changed of [PAGE.replace('&sign=', '&signature='), PAGE.replace('meter=track_query', 'meter=query'), '<html><body>Sample page</body></html>']) {
      expect(() => parseFirstLinePage(changed)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseFirstLinePage(CLOUDFLARE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('keeps a missing session, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: () => Response, opened?: () => Response) => carrier(site(body, opened)).track({ number: DELIVERED });
    await expect(lookup(() => html(CLOUDFLARE))).rejects.toMatchObject({ kind: 'challenge' });
    // The site's own throttle answers 403 "server busy"; another 403 refuses the visitor.
    await expect(lookup(() => html(BUSY, { status: 403 }))).rejects.toMatchObject({ kind: 'rate_limited', status: 403 });
    await expect(lookup(() => html('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => html('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'http://www.firstline56.com/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(() => html('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
    // The tracking page itself: without both cookies, moved, behind a check or changed, the lookup is not made.
    for (const [response, expected] of [
      [() => page(PAGE, [`${SESSION}; path=/`]), { kind: 'indeterminate', reason: 'session_rejected' }],
      [() => page(PAGE, []), { kind: 'indeterminate', reason: 'session_rejected' }],
      [() => page('', [], 404), { kind: 'transport', status: 404 }],
      [() => page('', [], 301), { kind: 'transport', status: 301 }],
      [() => page(CLOUDFLARE), { kind: 'challenge' }],
      [() => page(BUSY, [`${SESSION}; path=/`], 403), { kind: 'rate_limited', status: 403 }],
      [() => page('<html><body>Forbidden</body></html>', [], 403), { kind: 'challenge', status: 403 }],
      [() => page('<html><body>Sample page</body></html>'), { kind: 'schema' }],
    ] as const) {
      const fetcher = site(() => html(text('delivered.txt')), response);
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject(expected);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s from the page and from the lookup', async (status, kind) => {
      const fromLookup = site(() => new Response('', { status }));
      await expect(carrier(fromLookup).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      expect(fromLookup).toHaveBeenCalledTimes(2);
      const fromPage = site(() => html(text('delivered.txt')), () => new Response('', { status }));
      await expect(carrier(fromPage).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      expect(fromPage).toHaveBeenCalledTimes(1);
    });

  it('refuses what the tracker cannot look up, or a cancelled lookup, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1ST0000000001', '1ST000000000011', '2ST00000000001', 'IST00000000001', '1ST0000000000A', '0'.repeat(65)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeFirstLineNumber(' 1st-00000000001 ')).toBe(DELIVERED);
  });

  it('asks again, in a new session, after the tracker says it does not know a waybill it holds, up to three lookups', async () => {
    const missed = text('not-found.txt').replaceAll(UNKNOWN, DELIVERED);
    const answers = [missed, missed, text('delivered.txt')];
    const fetcher = site(() => html(answers.shift()!));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new FirstLineTracker({ fetcher, recorder }).fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(fetcher.mock.calls.map(([url]) => String(url) === FIRST_LINE_PAGE)).toEqual([true, false, true, false, true, false]);
    expect(recorder.step.mock.calls.map(([step]) => [step.step, step.outcome])).toEqual([['direct', 'indeterminate'], ['retry', 'ok']]);
    const unknown = site(() => html(text('not-found.txt')));
    await expect(carrier(unknown).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(unknown).toHaveBeenCalledTimes(6);
    // A refused session is not asked again.
    const refused = site(() => html(text('refused.txt')));
    await expect(carrier(refused).track({ number: DELIVERED })).rejects.toMatchObject({ reason: 'session_rejected' });
    expect(refused).toHaveBeenCalledTimes(2);
  });

  it('tries an attempt that hangs once more, in a new session, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url]) => String(url) === FIRST_LINE_PAGE)).toBe(true);
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([60, 120]);
  });

  it('routes a 1ST waybill to the adapter', async () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'first-line', confidence: 'high' });
    for (const number of ['1ST0000000001', '1ST000000000011', '1SZ00000000001']) expect(detectCarrierMatch(number).candidates).not.toContain('first-line');
    const fetcher = site(() => html(text('delivered.txt')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'first-line', source: 'first-line', result: { current_stage: 'delivered' } });
  });
});

describe('FIRST LINE status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'first-line', providerCode: 'code' in entry ? entry.code ?? null : null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
  });

  it("reads GOFO's delivery, wherever it left the parcel", () => {
    for (const spot of ['Door/Yard', 'Front Door/Porch']) {
      const description = `Delivered, ${spot}. For delivery issues & tracking support, contact GOFO at +1 000 000-0000 or support@example.com`;
      expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description }), spot).toEqual({ kind: 'mapped', stage: 'delivered' });
    }
  });

  it('reads its delivery naming where it left the parcel, wherever that is', () => {
    for (const description of ['Delivered. Position: Front Door', 'Delivered. Position: Mailbox']) {
      expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'delivered' });
    }
    expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(firstLineStage(null, 'delivered. position:')).toBeUndefined();
  });

  it("reads a partner's facility named by its code as transit, whichever code", () => {
    for (const description of ['Parcel received by ABC01.', 'Parcel received by XYZ9.']) {
      expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(firstLineStage(null, 'parcel received by sample')).toBeUndefined();
  });

  it("reads the last mile's failed case and its depot's receipt", () => {
    expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description: 'Case Fail,Unable to find recipient' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description: 'Shipment received' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const description of ['Departed from depot', 'Received at local depot']) {
      expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it('leaves the delivering partner’s wording to the shared rules', () => {
    expect(firstLineStage(null, 'delivered to depot')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'first-line', providerCode: null, description: 'Sample note' })).toEqual({ kind: 'unknown' });
  });
});
