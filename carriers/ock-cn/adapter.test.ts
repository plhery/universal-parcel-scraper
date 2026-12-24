import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { scopedWordingStage } from '../../core/status/scoped.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { classifyEvent } from '../../providers/shared/result.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter, OCK_PAGE, OckTracker } from './adapter.js';
import { normalizeOckNumber, ockPlace, parseOck } from './parser.js';
import { ockStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'OCK99999999971';
const OTHER = 'OCK99999999963';
const LOOKUP = 'query.php?meter=track_query&signature=0000000000000000000000000000test&timestamp=1790000000'
  + '&sign=TEST000000000000000000000000000000000000000000000000000000000000_-';
const SESSION = 'PHPSESSID=0000000000000000000000abcd';
const GUEST = 'guest-cookie=20260301000000-abcdefgh';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PAGE = text('page.html');
const REPLY = text('handed-over.txt');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html;charset=UTF-8', ...init.headers } });
const page = (body = PAGE, cookies = [`${SESSION}; path=/`, `${GUEST}; expires=Sun, 01-Mar-2027 00:00:00 GMT; Max-Age=31536000; path=/`], status = 200) =>
  new Response(body, { status, headers: [['Content-Type', 'text/html;charset=UTF-8'], ...cookies.map((cookie) => ['set-cookie', cookie] as [string, string])] });
/** A site that serves the tracking page, then `lookup` for the signed address. */
const site = (lookup: () => Response, opened: () => Response = () => page()) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url) === OCK_PAGE ? opened() : lookup()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CLOUDFLARE = '<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt={}</script></html>';

describe('OCK HTTP adapter', () => {
  it('opens the tracking page, then posts the number to the address it signed with both session cookies', async () => {
    const fetcher = site(() => html(REPLY));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new OckTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ock 9999999 9971 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[pageUrl, pageInit], [url, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(pageUrl).toBe('https://www.ock56.com/track.php');
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    // The random `sj` the page's script adds is left out: the tracker answers without it.
    expect(url).toBe(`https://www.ock56.com/${LOOKUP}`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: `track_number=${NUMBER}`, headers: {
      'User-Agent': 'SyntheticHost/1.0', Cookie: `${SESSION}; ${GUEST}`, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: OCK_PAGE } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ock-cn', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates the Chinese leg on Beijing’s clock and keeps the other places’ wall clocks, in the tracker’s order, each row once', () => {
    const result = parseOck(REPLY, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Your package has been handed over to the courier supplier', last_update: null,
      last_update_local: '2026-03-18T06:10:40', expected_delivery: null });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.location, event.description, event.stage, event.stage_source])).toEqual([
      ['2026-03-18T06:10:40', 'Edison, NJ, US', 'Your package has been handed over to the courier supplier', 'in_transit', 'carrier_map'],
      ['2026-03-17T07:45:12', 'Secaucus, NJ, 00000, US', 'Your package has been handed over to the courier supplier', 'in_transit', 'carrier_map'],
      ['2026-03-16T18:30:00', 'US', 'Warehouse handover, awaiting scanning, extraction, and internet access', 'in_transit', 'carrier_map'],
      ['2026-03-16T10:05:00', 'US', 'Customs Clearance Completed', 'in_transit', 'carrier_map'],
      ['2026-03-15T14:20:00', 'US', 'Custom Clearance in process - Import', 'customs', 'carrier_map'],
      ['2026-03-15T09:40:00', 'JP', 'Next stop destination airport', 'in_transit', 'carrier_map'],
      ['2026-03-15T08:55:00', 'US', 'Arrived at destination airport', 'in_transit', 'carrier_map'],
      ['2026-03-13T21:15:00', 'JP', 'Arrived at the International airport', 'in_transit', 'carrier_map'],
      ['2026-03-12T16:00:00+08:00', 'ShenZhen', 'Export customs declaration completed', 'in_transit', 'carrier_map'],
      ['2026-03-09T08:30:05+08:00', undefined, 'Depart from facility to service provider', 'in_transit', 'carrier_map'],
      ['2026-03-08T19:02:11+08:00', undefined, 'Packaged', 'in_transit', 'carrier_map'],
      ['2026-03-08T15:20:31+08:00', undefined, 'Scan receipt', 'accepted', 'carrier_map'],
      ['2026-03-06T10:12:45+08:00', undefined, 'Shipment information received', 'registered', 'carrier_map'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/9999999999999999971|<td|&nbsp;/);
  });

  it('leaves the rows abroad to be dated on their places’ clocks, which the tracker’s order follows', () => {
    // The flight leaves Japan at 00:40 UTC and lands in the United States at 12:55 UTC, though its wall clocks list it the other way.
    const dated = dateLocalClocks('ock-cn', parseOck(REPLY, NUMBER), Date.parse('2026-03-19T00:00:00Z'));
    expect(dated.events!.slice(0, 8).map((event) => [event.description, event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['Your package has been handed over to the courier supplier', '2026-03-18T06:10:40-04:00', 'America/New_York', 'place'],
      ['Your package has been handed over to the courier supplier', '2026-03-17T07:45:12-04:00', 'America/New_York', 'place'],
      ['Warehouse handover, awaiting scanning, extraction, and internet access', '2026-03-16T18:30:00-04:00', 'America/New_York', 'neighbour'],
      ['Customs Clearance Completed', '2026-03-16T10:05:00-04:00', 'America/New_York', 'neighbour'],
      ['Custom Clearance in process - Import', '2026-03-15T14:20:00-04:00', 'America/New_York', 'neighbour'],
      ['Next stop destination airport', '2026-03-15T09:40:00+09:00', 'Asia/Tokyo', 'place'],
      ['Arrived at destination airport', '2026-03-15T08:55:00-04:00', 'America/New_York', 'neighbour'],
      ['Arrived at the International airport', '2026-03-13T21:15:00+09:00', 'Asia/Tokyo', 'place'],
    ]);
    expect(dated.events!.slice(8).every((event) => event.time?.endsWith('+08:00') && !event.time_zone)).toBe(true);
  });

  it('keeps a row without a place after the parcel left China on its wall clock', () => {
    const result = parseOck(REPLY.replace('<td>US</td></tr><tr><td>2026-03-16 10:05:00', '<td></td></tr><tr><td>2026-03-16 10:05:00'), NUMBER);
    expect(result.events![2]).toEqual({ local_time: '2026-03-16T18:30:00', description: 'Warehouse handover, awaiting scanning, extraction, and internet access',
      stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it('dates what is filed ahead of the flight on Beijing’s clock, and the customs row at Kennedy in UTC', () => {
    const canada = REPLY.replace(/<tbody>.*<\/body>/s, `<tbody>${[
      ['2026-12-20 16:23:04', 'Customs Clearance Completed', 'KENNEDY CA'],
      ['2026-12-20 11:23:00', 'Customs Clearance Completed', 'MISSISSAUGA CA'],
      ['2026-12-19 05:57:00', 'Arrived at destination airport', 'YYZ YYZ CA'],
      ['2026-12-17 09:36:20', 'Estimated Time of Arrival12/19  05:05', 'YYZ YYZ CA'],
      ['2026-12-17 03:39:00', 'begin cleance', 'YYZ YYZ CA'],
    ].map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</body>`);
    const dated = dateLocalClocks('ock-cn', parseOck(canada, NUMBER), Date.parse('2026-12-21T00:00:00Z'));
    expect(dated.events!.map((event) => event.time)).toEqual(['2026-12-20T16:23:04Z', '2026-12-20T11:23:00-05:00', '2026-12-19T05:57:00-05:00',
      '2026-12-17T09:36:20+08:00', '2026-12-17T03:39:00+08:00']);
  });

  it('names a place once where the tracker writes it twice, with a space after each comma', () => {
    for (const [cell, place] of [
      ['Sample Town,CA,US Sample Town,CA,US', 'Sample Town, CA, US'], ['Sample Town,CA,00000,US', 'Sample Town, CA, 00000, US'],
      ['ShenZhen ShenZhen', 'ShenZhen'], ['US', 'US'], ['', ''], ['Sample Town Other Town', 'Sample Town Other Town'],
      ['Sample Town,CA,US Other Town,CA,US', 'Sample Town, CA, US Other Town, CA, US'], ['A A', 'A'],
    ] as const) expect(ockPlace(cell), cell).toBe(place);
  });

  it('reads the tracker’s answer for an unknown number as not found, and a refused session as nothing', async () => {
    expect(() => parseOck(text('not-found.txt'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(site(() => html(text('not-found.txt')))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(site(() => html(text('not-found.txt')))).recognize!(NUMBER)).resolves.toEqual({ known: false });
    for (const body of [text('refused.txt'), '非法提交！']) {
      const refused = site(() => html(body));
      await expect(carrier(refused).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
      // A refused session is not asked again.
      expect(refused).toHaveBeenCalledTimes(2);
    }
    expect(() => parseOck('error{FGF}系统繁忙', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseOck('error{FGF}', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps only a reply for the number asked for', () => {
    expect(() => parseOck(REPLY, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'OCK did not answer for the number once' }));
    const block = REPLY.slice(REPLY.indexOf('<div class="rows">'));
    expect(() => parseOck(`${REPLY}${block}`, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Another number's block beside it is set aside.
    expect(parseOck(`${REPLY}${block.replace(NUMBER, OTHER)}`, NUMBER).events).toHaveLength(13);
  });

  it('reads a listed number without rows as no history yet', () => {
    const empty = REPLY.replace(/<tbody>.*<\/body>/s, '<tbody></body>');
    expect(() => parseOck(empty, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('rejects a changed reply', () => {
    for (const [index, body] of [
      '',
      '<html><body>Sample maintenance page</body></html>',
      REPLY.replace('ok{FGF}', 'done{FGF}'),
      REPLY.replaceAll('<div class="rows">', '<div class="row">'),
      REPLY.replace(/<tbody>.*$/s, ''),
      REPLY.replace('2026-03-18 06:10:40', '18/03/2026 06:10'),
      REPLY.replace('2026-03-18 06:10:40', '2026-03-18 24:00:00'),
      REPLY.replace('2026-03-18 06:10:40', '2026-02-30 06:10:40'),
      REPLY.replace('<td>JP</td>', '<td>JP</td><td>Sample</td>'),
      REPLY.replace(/<tbody>(.*)<\/body>/s, (_all, rows: string) => `<tbody>${rows.repeat(25)}</body>`),
    ].entries()) {
      expect(() => parseOck(body, NUMBER), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseOck(CLOUDFLARE, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('keeps a missing session, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: () => Response, opened?: () => Response) => carrier(site(body, opened)).track({ number: NUMBER });
    await expect(lookup(() => html(CLOUDFLARE))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => html('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'https://www.ock56.com/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(() => html('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
    // The tracking page itself: without both cookies, moved, behind a check or changed, the lookup is not made.
    for (const [response, expected] of [
      [() => page(PAGE, [`${SESSION}; path=/`]), { kind: 'indeterminate', reason: 'session_rejected' }],
      [() => page(PAGE, []), { kind: 'indeterminate', reason: 'session_rejected' }],
      [() => page('', [], 404), { kind: 'transport', status: 404 }],
      [() => page('', [], 301), { kind: 'transport', status: 301 }],
      [() => page(CLOUDFLARE), { kind: 'challenge' }],
      [() => page('<html><body>Forbidden</body></html>', [], 403), { kind: 'challenge', status: 403 }],
      [() => page(PAGE.replace('meter=track_query', 'meter=query')), { kind: 'schema' }],
    ] as const) {
      const fetcher = site(() => html(REPLY), response);
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject(expected);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s from the page and from the lookup', async (status, kind) => {
      const fromLookup = site(() => new Response('', { status }));
      await expect(carrier(fromLookup).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fromLookup).toHaveBeenCalledTimes(2);
      const fromPage = site(() => html(REPLY), () => new Response('', { status }));
      await expect(carrier(fromPage).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fromPage).toHaveBeenCalledTimes(1);
    });

  it('refuses what the tracker cannot look up, or a cancelled lookup, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['OCK1', 'OCKOCKOCK', '0'.repeat(41), 'OCK9999999997/1']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeOckNumber(' ock-9999999 9971 ')).toBe(NUMBER);
  });

  it('tries an attempt that hangs once more, in a new session, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url]) => String(url) === OCK_PAGE)).toBe(true);
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([60, 120]);
  });

  it('offers OCK for its own prefix and eleven digits, and the tracker settles it', async () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'ock-cn', confidence: 'high' });
    for (const number of ['OCK9999999997', 'OCK999999999711', 'OCX99999999971']) expect(detectCarrierMatch(number).candidates).not.toContain('ock-cn');
    await expect(carrier(site(() => html(REPLY))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const tracker = createTracker({ fetcher: site(() => html(REPLY)), providers: [], env: {} });
    await expect(tracker.track({ number: NUMBER, carrier: 'ock-cn' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'ock-cn', source: 'ock-cn', result: { current_stage: 'in_transit' } });
  });
});

describe('OCK status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'ock-cn', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual('stage' in entry ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap', note: entry.note });
    }
    expect(statusMapAnswer({ carrier: 'ock-cn', providerCode: null, description: 'Sample note' })).toEqual({ kind: 'unknown' });
  });

  it('gives forecasts and warnings no stage, and a parcel at its pickup point its own', () => {
    for (const wording of ['Estimated Time of Departure11/30 03:35', 'Estimated Time of Arrival2026-12-17 03:35:10', 'EXPECTED DELIVERY DATE UPDATED',
      'DELIVERY MAY BE DELAYED']) expect(ockStage(wording), wording).toBeNull();
    expect(ockStage('Arriving at the self pickup point and waiting for self pickup')).toEqual({ stage: 'ready_for_pickup', source: 'carrier_map' });
  });

  it('reads the hand-over to the delivery company in a provider’s copy as transit, not as the round', () => {
    const wording = 'Your package has been handed over to the courier supplier';
    expect(scopedWordingStage(wording, { carrier: 'ock-cn', provider: '17TRACK' })).toBe('in_transit');
    expect(scopedWordingStage(wording, { carrier: 'first-line', provider: '17TRACK' })).toBeUndefined();
    expect(classifyEvent(wording)).toMatchObject({ stage: 'in_transit' });
  });
});
