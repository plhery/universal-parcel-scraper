import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter, CNTOIN_PAGE, CntoinTracker } from './adapter.js';
import { normalizeCntoinNumber, parseCntoin } from './parser.js';
import { cntoinStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { scanTemplate } from '../../core/status/templates.js';

const NUMBER = 'B1000000019';
const OTHER = 'B1000000027';
const LOOKUP = `query.php?meter=track_query&nonce=${'0'.repeat(20)}&timestamp=1790000000&yztype=&sign=${'0'.repeat(40)}`;
const SESSION = 'PHPSESSID=0000000000000000000000abcd';
const TOKEN = 'tokenc=0000000000000000000000000000ef01';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PAGE = text('page.html');
const REPLY = text('received.json');
const UNKNOWN = text('not-found.json');
/** The reply with its HTML changed, as the tracker would send it. */
const changed = (change: (html: string) => string, reply = REPLY) => {
  const { status, data } = JSON.parse(reply) as { status: string; data: string };
  return JSON.stringify({ status, data: change(data) });
};
const row = (time: string, area: string, wording: string) => `<dl class="tbody"><dd class="w1">${time}</dd><dd class="w2">${area}</dd><dd class="w3">${wording}</dd></dl>`;
const RECEIVED = row('2026-03-03 14:05:12', '机场仓库9', 'Order Received');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html;charset=UTF-8', ...init.headers } });
const page = (body = PAGE, cookies = [`${SESSION}; path=/`, 'guest-cookie=20260301000000-abcdefgh; path=/', `${TOKEN}; path=/`], status = 200) =>
  new Response(body, { status, headers: [['Content-Type', 'text/html;charset=UTF-8'], ...cookies.map((cookie) => ['set-cookie', cookie] as [string, string])] });
/** A site that serves the home page, then `lookup` for the signed address. */
const site = (lookup: () => Response, opened: () => Response = () => page()) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url) === CNTOIN_PAGE ? opened() : lookup()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CNTOIN HTTP adapter', () => {
  it('opens the home page, then posts the waybill to the address it signed with both session cookies', async () => {
    const fetcher = site(() => html(REPLY));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new CntoinTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' b 1000000 019 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[pageUrl, pageInit], [url, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(pageUrl).toBe('http://www.cntoin.com/');
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    // The random `sj` the page's script adds is left out, and the postcode lookup's address beside it is not taken.
    expect(url).toBe(`http://www.cntoin.com/${LOOKUP}`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: `query_number=${NUMBER}`, headers: {
      Cookie: `${SESSION}; ${TOKEN}`, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: CNTOIN_PAGE } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'cntoin', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates the airport warehouse’s intake on Beijing’s clock and leaves the warehouse out of the places', () => {
    expect(parseCntoin(REPLY, NUMBER)).toEqual({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Order Received',
      last_update: '2026-03-03T14:05:12+08:00', expected_delivery: null, destination_country: 'IN',
      events: [{ time: '2026-03-03T14:05:12+08:00', description: 'Order Received', stage: 'accepted', stage_source: 'carrier_map' }],
    });
  });

  it('keeps the wall clock of rows elsewhere, newest first whichever way they are listed', () => {
    const later = [row('2026-03-07 10:20:30', 'Sample Hub', 'In transit'), row('2026-03-06 09:10:11', 'DELHI', 'Arrived at destination airport')];
    const parsed = [
      changed((data) => data.replace(RECEIVED, [...later, RECEIVED].join(''))),
      changed((data) => data.replace(RECEIVED, [RECEIVED, ...[...later].reverse()].join(''))),
    ].map((reply) => parseCntoin(reply, NUMBER));
    expect(parsed[1]).toEqual(parsed[0]);
    expect(parsed[0]).toMatchObject({ current_stage: 'in_transit', last_status_text: 'In transit', last_update: null, last_update_local: '2026-03-07T10:20:30' });
    expect(parsed[0]!.events!.map((event) => [event.time ?? event.local_time, event.location])).toEqual([
      ['2026-03-07T10:20:30', 'Sample Hub'], ['2026-03-06T09:10:11', 'DELHI'], ['2026-03-03T14:05:12+08:00', undefined]]);
    expect(dateLocalClocks('cntoin', parsed[0]!, Date.parse('2026-03-08T00:00:00Z')).events!.map((event) => event.time)).toEqual([
      '2026-03-07T10:20:30+05:30', '2026-03-06T09:10:11+05:30', '2026-03-03T14:05:12+08:00']);
  });

  it('gives the transfer number without naming a delivery company, and not the waybill again', () => {
    const transfer = (value: string) => parseCntoin(changed((data) => data.replace('<dd class="w2"></dd>', `<dd class="w2">${value}</dd>`)), NUMBER);
    expect(transfer('SAMPLE000001')).toMatchObject({ delivery_tracking_number: 'SAMPLE000001' });
    expect(transfer('SAMPLE000001').delivery_carrier).toBeUndefined();
    for (const value of [NUMBER, '-', '见备注']) expect(transfer(value).delivery_tracking_number, value).toBeUndefined();
  });

  it('takes a sign-off time as the delivery, and an empty date in its place as none', () => {
    const signed = (value: string) => parseCntoin(changed((data) => data.replace(/<dd class="w5"><\/dd>/, `<dd class="w5">${value}</dd>`)), NUMBER);
    expect(signed('2026-03-09<br>15:00:00')).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    for (const value of ['0000-00-00<br>00:00:00', '1970-01-01<br>08:00:00', '-', '未签收']) expect(signed(value), value).toMatchObject({ current_stage: 'accepted' });
  });

  it('reads a waybill the tracker holds nothing for as no history, and a refused session as nothing', async () => {
    expect(() => parseCntoin(UNKNOWN, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'portal_not_found' }));
    await expect(carrier(site(() => html(UNKNOWN))).recognize!(NUMBER)).resolves.toMatchObject({ known: false });
    const refused = site(() => html(text('refused.json')));
    await expect(carrier(refused).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
    // A refused session is not asked again.
    expect(refused).toHaveBeenCalledTimes(2);
    // Another notice, or another number's, says nothing about this one.
    for (const body of [UNKNOWN.replace('没有查询到轨迹信息', '系统繁忙'), UNKNOWN.replace(NUMBER, OTHER), '{"status":"error","errmsg":"系统繁忙"}', '{}']) {
      const error = (() => { try { return parseCntoin(body, NUMBER); } catch (cause) { return cause; } })();
      expect(error, body).toMatchObject({ kind: 'indeterminate' });
      expect((error as { reason?: string }).reason, body).toBeUndefined();
    }
  });

  it('keeps only a reply for the waybill asked for, and reads one without rows as listed', () => {
    expect(() => parseCntoin(REPLY, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'CNTOIN answered for another waybill' }));
    expect(() => parseCntoin(changed((data) => data.replace(RECEIVED, '')), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('rejects a changed reply', () => {
    for (const [index, body] of [
      '', '[]', '<html><body>Sample maintenance page</body></html>',
      changed((data) => data.replace('<div class="list">', '<div class="rows">')),
      changed((data) => `${data}${data}`),
      changed((data) => data.replace('<div class="info">', '<div class="parcel">')),
      changed((data) => data.replace('<dd class="w4">印度</dd>', '')),
      changed((data) => data.replace('2026-03-03 14:05:12</dd>', '03/03/2026 14:05</dd>')),
      changed((data) => data.replace('2026-03-03 14:05:12</dd>', '2026-03-03 24:00:00</dd>')),
      changed((data) => data.replace('2026-03-03 14:05:12</dd>', '2026-02-30 14:05:12</dd>')),
      changed((data) => data.replace('<dd class="w3">Order Received</dd>', '')),
      changed((data) => data.replace('Order Received', '')),
      changed((data) => data.replace(RECEIVED, RECEIVED.repeat(301))),
    ].entries()) {
      expect(() => parseCntoin(body, NUMBER), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps a missing session, a moved page, a browser check and a server fault apart', async () => {
    const lookup = (body: () => Response, opened?: () => Response) => carrier(site(body, opened)).track({ number: NUMBER });
    await expect(lookup(() => html(REPLY), () => page(PAGE, [`${SESSION}; path=/`]))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
    await expect(lookup(() => html(REPLY), () => page('', [], 404))).rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(lookup(() => html(REPLY), () => page(PAGE.replace('meter=track_query', 'meter=query')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(() => html('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => html('', { status: 500 }))).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('refuses what is no waybill, or a cancelled lookup, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['B12345678', 'B12345678901', 'C1000000019', 'TEST0000000000']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeCntoinNumber(' b-1000000 019 ')).toBe(NUMBER);
  });

  it('tries an attempt that hangs once more, in a new session, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([60, 120]);
  });

  it('is offered for B and nine or ten digits, and asked only for a lookup from its line', async () => {
    for (const number of ['B105615218', NUMBER]) {
      expect(detectCarrierMatch(number).candidates, number).toContain('cntoin');
      for (const countryHint of ['IN', 'CN']) expect(recognitionAskedCarriers(number, { countryHint }), number).toContain('cntoin');
      for (const countryHint of ['IT', undefined]) expect(recognitionAskedCarriers(number, { countryHint }), number).not.toContain('cntoin');
    }
    const tracker = createTracker({ fetcher: site(() => html(REPLY)), providers: [], env: {} });
    await expect(tracker.track({ number: NUMBER, carrier: 'cntoin' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'cntoin', source: 'cntoin', result: { current_stage: 'accepted' } });
  });

  it('reads the departure from its warehouse and the customs inspection, with their common texts', () => {
    for (const [description, stage, text] of [['Shipment leave Shenzhen warehouse', 'in_transit', 'departed_facility'],
      ['Customs inspection', 'customs', 'customs_inspection']] as const) {
      expect(cntoinStage(description), description).toEqual({ stage, source: 'carrier_map' });
      expect(scanTemplate('cntoin', { description, stage })?.id, description).toBe(text);
    }
  });

  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'cntoin', providerCode: null, description: entry.wording }), entry.wording).toEqual({ kind: 'mapped', stage: entry.stage });
    }
  });
});
