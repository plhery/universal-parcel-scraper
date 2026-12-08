import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, GLOBAL_BUSINESS_TRACKING, GlobalBusinessTracker } from './adapter.js';
import { globalBusinessRequest, normalizeGlobalBusinessNumber, parseGlobalBusinessForm, parseGlobalBusinessReply } from './parser.js';
import { globalBusinessStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The consignment note number on the sample label of Global Business's download page, a test booking. The fixtures are
// the tracking page, its answer for that number and its answer for an invented one, as the tracker sent them.
const NUMBER = '7179286690';
const UNKNOWN = '999999999999';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
// Answers the page for a GET and the lookup for a POST.
const routed = (lookup: () => Response, page: () => Response = () => html(fixture('page'))) =>
  vi.fn<typeof fetch>().mockImplementation(async (_url, init) => (init?.method === 'POST' ? lookup() : page()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The answer with its table's rows replaced.
const withRows = (rows: string) => fixture('found').replace(/<tbody>[\s\S]*<\/tbody>/, `<tbody>${rows}</tbody>`);
const tr = (...cells: string[]) => `<tr>${cells.map((cell) => `<td>\n  ${cell}\n</td>`).join('')}</tr>`;

describe('Global Business HTTP adapter', () => {
  it('opens the tracking page for its view state, then posts the number back with it, as its form does', async () => {
    const fetcher = routed(() => html(fixture('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new GlobalBusinessTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 717-928 6690 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'registered' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET'])).toEqual([
      [GLOBAL_BUSINESS_TRACKING, 'GET'], [GLOBAL_BUSINESS_TRACKING, 'POST']]);
    const [, page] = fetcher.mock.calls[0]!;
    expect(page).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const [, post] = fetcher.mock.calls[1]!;
    expect(post).toMatchObject({ redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://vip.global-business.com.tw', Referer: GLOBAL_BUSINESS_TRACKING, 'User-Agent': 'SyntheticHost/1.0' } });
    const form = parseGlobalBusinessForm(fixture('page'));
    expect(Object.fromEntries(new URLSearchParams(String(post!.body)))).toEqual({ __VIEWSTATE: form.viewState,
      __VIEWSTATEGENERATOR: '09431AB1', __EVENTVALIDATION: form.validation, txtQueryValue: NUMBER, btnQuery: '查詢貨件狀態' });
    expect(String(post!.body)).toBe(globalBusinessRequest(form, NUMBER));
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'global-business-tw', step: 'direct', outcome: 'ok' }));
  });

  it('reads the parcel\'s rows, newest first, on their wall clocks', () => {
    expect(parseGlobalBusinessReply(fixture('found'), NUMBER)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: '確認接單',
      last_update: null, last_update_local: '2022-07-28T17:45', expected_delivery: null,
      events: [{ local_time: '2022-07-28T17:45', description: '確認接單', stage: 'registered', stage_source: 'carrier_map' }],
    });
    const result = parseGlobalBusinessReply(withRows(tr('配送中', '2022/07/29 09:05') + tr('物流士已取件', '2022/07/28 18:30')
      + tr('B', '2022/07/28 18:30:05') + tr('A', '2022/07/28 18:30:05') + tr('確認接單', '2022/7/28 17:45')), NUMBER);
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage ?? null])).toEqual([
      ['2022-07-29T09:05', '配送中', 'out_for_delivery'],
      ['2022-07-28T18:30:05', 'B', null],
      ['2022-07-28T18:30:05', 'A', null],
      ['2022-07-28T18:30', '物流士已取件', 'accepted'],
      ['2022-07-28T17:45', '確認接單', 'registered'],
    ]);
    // Wording the map does not know takes the shared rules, and stays unstaged when they do not know it either.
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'wording:language',
      last_status_text: '配送中' });
    const unstaged = parseGlobalBusinessReply(withRows(tr('Z', '2022/07/29 09:05') + tr('確認接單', '2022/07/28 17:45')), NUMBER);
    expect(unstaged).toMatchObject({ status: 'unknown', last_status_text: 'Z' });
    expect(unstaged).not.toHaveProperty('current_stage');
  });

  it('says a number is not found only when the page has no data for that number', async () => {
    await expect(carrier(routed(() => html(fixture('not-found')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    expect(() => parseGlobalBusinessReply(fixture('not-found'), '999999999998')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlobalBusinessReply(fixture('found'), '7179286691')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlobalBusinessReply(fixture('not-found').replace('查無此筆資料', '系統忙碌中'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // The page without either block: its error message, or a lookup it did not run.
    expect(() => parseGlobalBusinessReply(fixture('page'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlobalBusinessReply(withRows(''), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('keeps a refusal, a block page and a changed page apart from a missing parcel', async () => {
    await expect(carrier(routed(() => html('', 403))).track({ number: NUMBER })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(routed(() => html(''), () => html('', 429))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(routed(() => html(''), () => html('', 302, { Location: '/' }))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'transport' });
    // A server error says nothing about the number.
    await expect(carrier(routed(() => html('', 500))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(() => parseGlobalBusinessForm(challenge)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseGlobalBusinessReply(challenge, NUMBER)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseGlobalBusinessForm('<html><body><form></form></body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGlobalBusinessReply('<html><body></body></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const rows of [tr('確認接單', '2022/02/30 17:45'), tr('確認接單', '2022/07/28 24:45'), tr('確認接單', 'soon'), tr('', '2022/07/28 17:45'),
      tr('確認接單', '2022/07/28 17:45', 'x')]) {
      expect(() => parseGlobalBusinessReply(withRows(rows), NUMBER), rows).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('refuses a number that is not one without a request', async () => {
    const fetcher = routed(() => html(fixture('found')));
    for (const number of ['', '12345', 'GB7179286690', '1'.repeat(21), `${NUMBER},${NUMBER}`]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeGlobalBusinessNumber('717 928-6690')).toBe(NUMBER);
  });

  it('tries a read that hangs once more with a new page, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 30, reply: () => html(fixture('page')) },
      { afterMs: 20, reply: () => html(fixture('found')) }]);
    const answered = carrier(recovered.fetcher).track({ number: NUMBER }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(answered).resolves.toMatchObject({ current_stage: 'registered' });
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 230, 250]);

    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('routes a number the caller names Global Business\'s to the adapter, and dates its rows on Taiwan\'s clock', async () => {
    const tracker = createTracker({ fetcher: routed(() => html(fixture('found'))), providers: [], env: {} });
    const answer = await tracker.track({ number: NUMBER, carrier: 'global-business-tw' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'global-business-tw', source: 'global-business-tw', result: { current_stage: 'registered' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2022-07-28T17:45', time: '2022-07-28T17:45:00+08:00' });
    expect(carrierIdFromName('全球快遞')).toBe('global-business-tw');
    // Detection does not claim ten digits, which many carriers' numbers share.
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('global-business-tw');
  });
});

describe('Global Business status vocabulary', () => {
  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMap.stage(null, entry.wording), entry.wording).toBe(entry.stage);
      expect(globalBusinessStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'global-business-tw', providerCode: null, description: '物流士已取件' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
  });
});
