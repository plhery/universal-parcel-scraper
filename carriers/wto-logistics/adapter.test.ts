import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { createTracker } from '../../facade/index.js';
import { adapter, WTO_ENDPOINT, WTO_PAGE, WtoTracker } from './adapter.js';
import { normalizeWtoNumber, parseWto } from './parser.js';
import { statusMap, wtoLabel, wtoStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Kuaidi100's 華信物流 page gives this number to try; the fixture is the endpoint's reply for it.
const SAMPLE = 'CHNWTO9973546041400';
const UNKNOWN = 'CHNWTO0000000000199';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const sample = () => JSON.parse(fixture('public-sample')) as Record<string, unknown>[];
const reply = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
const site = (answer: () => Response = () => reply(fixture('public-sample'))) => vi.fn<typeof fetch>().mockImplementation(async () => answer());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:"managed"};</script></body></html>';

describe('WTO Logistics HTTP adapter', () => {
  it("posts the waybill as the page's map does", async () => {
    const fetcher = site();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new WtoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' chnwto 9973546041400 ', { budgetMs: 2000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(WTO_ENDPOINT);
    expect(init).toMatchObject({ method: 'POST', body: `f-orderno=${SAMPLE}`, redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
        Referer: `${WTO_PAGE}?key=${SAMPLE}`, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'wto-logistics', step: 'direct', outcome: 'ok' }));
  });

  it('reads the public sample: the crossing to Pingtan, then China Post to the locker', () => {
    const result = parseWto(sample(), SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收,协议信箱：菜鸟裹裹', last_update: '2019-05-08T12:05:07+08:00', expected_delivery: null,
      delivered_at: '2019-05-08T12:05:07+08:00', delivery_tracking_number: '9973546041400' });
    expect(result).not.toHaveProperty('delivery_carrier');
    const events = result.events!;
    // Twenty rows, two of them the same delivery once the postman is left out.
    expect(events).toHaveLength(19);
    expect(events[0]).toEqual({ time: '2019-05-08T12:05:07+08:00', description: '已签收,协议信箱：菜鸟裹裹', stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[1]).toEqual({ time: '2019-05-08T10:57:01+08:00', description: '【邮政杭州市丁桥投递组】安排投递', location: '浙江, 杭州市, 江干区, 丁桥镇',
      stage: 'out_for_delivery', stage_source: 'carrier_map' });
    expect(events.find((event) => event.description === '到达【杭州中心】')).toEqual({ time: '2019-05-07T19:40:46+08:00',
      description: '到达【杭州中心】', location: '杭州中心', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events.find((event) => event.description === '【平潭两岸快件中心】已抵达，清关中')).toMatchObject({ location: '平潭', stage: 'customs' });
    expect(events.at(-1)).toEqual({ time: '2019-04-29T08:21:00+08:00', description: '【台湾海外仓】已包装', location: '台北港',
      stage: 'accepted', stage_source: 'carrier_map' });
    for (const event of events) expect(event.description).not.toMatch(/投递员|揽投员|13800000000/);
    expect(result).toMatchObject({ courier_name: expect.any(String), courier_phone: '13800000000', delivery_note: '协议信箱：菜鸟裹裹' });
    expect(viewerText(result)).not.toMatch(/13800000000|菜鸟裹裹/);
    expect(viewerText(result)).not.toContain(result.courier_name!);
  });

  it('keeps rows at one instant in the endpoint order and names no partner when the rows disagree', () => {
    const rows = sample();
    rows[5] = { ...rows[5], sEmsOrderNo: '9973546041401' };
    const result = parseWto(rows, SAMPLE);
    expect(result).not.toHaveProperty('delivery_tracking_number');
    const sameInstant = result.events!.filter((event) => event.time === '2019-05-08T10:57:01+08:00').map((event) => event.description);
    expect(sameInstant).toEqual(['【邮政杭州市丁桥投递组】安排投递', '【邮政杭州市丁桥投递组】正在投递']);
  });

  it('answers not found, another waybill, a block page and a changed reply as such', async () => {
    await expect(carrier(site(() => reply(fixture('not-found')))).track({ number: UNKNOWN })).rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    const other = sample().map((row) => ({ ...row, sWtoOrderNo: 'CHNWTO9973546041401' }));
    expect(() => parseWto(other, SAMPLE)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parseWto({ data: [] }, SAMPLE)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parseWto([{ ...sample()[0], dCreateTime: '2019-05-08' }], SAMPLE)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    await expect(carrier(site(() => reply(CHALLENGE, { headers: { 'Content-Type': 'text/html' } }))).track({ number: SAMPLE }))
      .rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(site(() => reply('<html>Server Error</html>'))).track({ number: SAMPLE })).rejects.toMatchObject({ name: 'SchemaError' });
  });

  it('keeps refusals, rate limits and redirects apart from not found', async () => {
    const answer = (response: () => Response) => carrier(site(response)).track({ number: SAMPLE });
    await expect(answer(() => reply('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer(() => reply('', { status: 403 }))).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(answer(() => reply('', { status: 302, headers: { Location: '/' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('takes only CHNWTO waybills, before any request', async () => {
    const fetcher = site();
    for (const number of ['9973546041400', 'CHNJFS99415962DIL', 'CHNWTO123', '']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeWtoNumber('chnwto 9973 5460-41400')).toBe(SAMPLE);
  });

  it('tries a request that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 50, reply: () => reply(fixture('not-found')) }]);
    const answered = expect(carrier(recovered.fetcher).track({ number: UNKNOWN }, { budgetMs: 400 })).rejects.toMatchObject({ kind: 'not_found' });
    await vi.advanceTimersByTimeAsync(250);
    await answered;
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 250]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: SAMPLE }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('detects its waybills and routes them to the adapter', async () => {
    expect(detectCarrierMatch(SAMPLE)).toMatchObject({ carrier: 'wto-logistics', confidence: 'high' });
    const tracker = createTracker({ fetcher: site(), providers: [], env: {} });
    await expect(tracker.track({ number: SAMPLE }, { budgetMs: 3000 })).resolves.toMatchObject({ carrier: 'wto-logistics', source: 'wto-logistics',
      result: { current_stage: 'delivered', delivery_tracking_number: '9973546041400' } });
  });
});

describe('WTO Logistics status vocabulary', () => {
  it('records every label the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(wtoStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(wtoLabel('离开【杭州】，下一站【丁桥投递】')).toBe('离开，下一站');
    expect(wtoLabel('已签收,协议信箱：菜鸟裹裹')).toBe('已签收');
    expect(statusMapAnswer({ carrier: 'wto-logistics', providerCode: null, description: '【邮政杭州市丁桥投递组】正在投递' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
