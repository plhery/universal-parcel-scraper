import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, IBUY_PAGE, IBUY_RELAY, IbuyTracker } from './adapter.js';
import { ibuyResult, normalizeIbuyNumber, parseIbuyPage, parseIbuyRelay } from './parser.js';
import { ibuyStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Kuaidi100's 爱拜物流 page gives this number to try; the fixtures are iBuy's replies for it.
const SAMPLE = 'CNIBUY231200101DE';
const UNKNOWN = 'CNIBUY000000000DE';
const PAGE = `${IBUY_PAGE}?ydh=${SAMPLE}`;

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const reply = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
/** The page, then the courier's rows, as the site answers them. */
const site = (relay: () => Response = () => reply(fixture('public-sample-relay')), page: () => Response = () => reply(fixture('public-sample'))) =>
  vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === IBUY_RELAY ? relay() : page()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:"managed"};</script></body></html>';

describe('iBuy Logistics HTTP adapter', () => {
  it('opens the waybill page, then asks for the courier rows by the id that page names', async () => {
    const fetcher = site();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new IbuyTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cnibuy 231200101-de ', { budgetMs: 2000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [[pageUrl, pageInit], [relayUrl, relayInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect(String(pageUrl)).toBe(PAGE);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(String(relayUrl)).toBe(IBUY_RELAY);
    expect(relayInit).toMatchObject({ method: 'POST', body: 'lx=status_ajax&ydid=43364',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest', Referer: PAGE } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ibuy-logistics', step: 'direct', outcome: 'ok' }));
  });

  it("reads the public sample: iBuy's steps on Beijing time around DHL's rows, which keep their wall clocks", () => {
    const result = ibuyResult(parseIbuyPage(fixture('public-sample'), SAMPLE), parseIbuyRelay(fixture('public-sample-relay')));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: '完成', last_update: '2024-02-05T00:18:39+08:00', expected_delivery: null,
      delivery_carrier: 'dhl', delivery_tracking_number: 'CB100959254DE' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result).not.toHaveProperty('history_truncated');
    const events = result.events!;
    expect(events).toHaveLength(25);
    // iBuy's closing step, newest, moves nothing; DHL's delivery under it sets the stage.
    expect(events[0]).toEqual({ time: '2024-02-05T00:18:39+08:00', local_time: '2024-02-05T00:18:39', time_zone: 'Asia/Shanghai',
      time_zone_basis: 'carrier', description: '完成' });
    expect(events[1]).toEqual({ local_time: '2023-12-31T17:10:00', description: 'Delivery successful.', location: 'China',
      stage: 'delivered', stage_source: 'wording:language' });
    expect(events.find((event) => event.description === 'Export parcel center.')).toMatchObject({ location: 'Germany', local_time: '2023-12-09T03:54:00' });
    // A row without a place keeps its wall clock alone.
    expect(events.find((event) => event.description === 'Order data transmitted electronically.')).toEqual({ local_time: '2023-12-07T14:11:00',
      description: 'Order data transmitted electronically.', stage: 'registered', stage_source: 'wording:language' });
    expect(events.slice(-2)).toEqual([
      { time: '2023-12-07T18:28:05+08:00', local_time: '2023-12-07T18:28:05', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier',
        description: '快递送货中', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2023-12-07T18:23:26+08:00', local_time: '2023-12-07T18:23:26', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier',
        description: '待出库', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
  });

  it("keeps iBuy's steps and the courier's number when the courier's rows do not come, as a history cut short", async () => {
    for (const relay of [() => reply('', { status: 502 }), () => reply(CHALLENGE, { status: 403 })]) {
      const result = await carrier(site(relay)).track({ number: SAMPLE }, { budgetMs: 2000 });
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '完成',
        delivery_carrier: 'dhl', delivery_tracking_number: 'CB100959254DE', history_truncated: true });
      expect(result.events!.map((event) => event.description)).toEqual(['完成', '快递送货中', '待出库']);
    }
    // A relay without rows is a courier that has none yet, not a cut.
    const empty = await carrier(site(() => reply('<!--显示状态内容-->'))).track({ number: SAMPLE }, { budgetMs: 2000 });
    expect(empty).not.toHaveProperty('history_truncated');
  });

  it('reads a page without a hand-over from its own steps alone, without asking for courier rows', async () => {
    const waiting = fixture('public-sample').replace(/<!-{5,}主表:快递查询[\s\S]*<\/tbody>/, '</tbody>')
      .replace(/<font class="red2">[^<]*<\/font>/, '');
    const fetcher = site(undefined, () => reply(waiting));
    await expect(carrier(fetcher).track({ number: SAMPLE })).resolves.toMatchObject({ status: 'in_transit', last_status_text: '快递送货中',
      events: [{ description: '快递送货中' }, { description: '待出库' }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(parseIbuyPage(waiting, SAMPLE)).toMatchObject({ relay: null, partner: null });
  });

  it('names only a courier the catalog tracks, by a number of its own', () => {
    const named = (courier: string) => parseIbuyPage(fixture('public-sample').replace('DHL(国际件)：CB100959254DE', courier), SAMPLE).partner;
    expect(named('DHL(国际件)：CB100959254DE')).toEqual({ delivery_carrier: 'dhl', delivery_tracking_number: 'CB100959254DE' });
    expect(named('EMS：CB100959254DE')).toBeNull();
    expect(named('DHL(国际件)：123')).toBeNull();
    expect(named('DHL(国际件)')).toBeNull();
  });

  it('tells a missing waybill, another waybill, a block page and a changed reply apart', async () => {
    await expect(carrier(site(undefined, () => reply(fixture('not-found')))).track({ number: UNKNOWN })).rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    expect(() => parseIbuyPage(fixture('public-sample'), 'CNIBUY231200102DE')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseIbuyPage(CHALLENGE, SAMPLE)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseIbuyPage('<div>Something else</div>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const page = fixture('public-sample');
    expect(() => parseIbuyPage(page.replace('2023-12-07 18:23:26', '2023-02-30 18:23:26'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIbuyPage(page.replace('<strong>2023-12-07 18:23:26</strong>', ''), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIbuyPage(page.replace(/待出库/, ''), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIbuyPage(page.replace('</tbody>\n\t</table>', '</tbody></table>' + page), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseIbuyRelay(fixture('public-sample-relay').replace('2023-12-31 17:10:00', 'yesterday'))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps refusals, rate limits and moved routes out of not-found', async () => {
    const page = (respond: () => Response) => carrier(site(undefined, respond)).track({ number: SAMPLE });
    await expect(page(() => reply('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(page(() => reply('', { status: 403 }))).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(page(() => reply('', { status: 302, headers: { Location: '/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(page(() => reply(CHALLENGE))).rejects.toMatchObject({ name: 'ChallengeError' });
  });

  it('refuses a number the lookup does not hold without a request', async () => {
    const fetcher = site();
    for (const number of ['', 'CNIBUY', 'IBUY231200101DE', 'CNIBUY12345DE', '170410024305796', 'CNIBUY231200101']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeIbuyNumber('cnibuy 2312-00101 de')).toBe(SAMPLE);
  });

  it('tries a page that hangs once more, and ends inside the budget', async () => {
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

  it('detects its waybills and routes them to the adapter, which dates the courier rows by their place', async () => {
    expect(detectCarrierMatch(SAMPLE)).toMatchObject({ carrier: 'ibuy-logistics', confidence: 'high' });
    const fetcher = site();
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    const answer = await tracker.track({ number: SAMPLE }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'ibuy-logistics', source: 'ibuy-logistics', result: { current_stage: 'delivered' } });
    const events = answer.result.events;
    expect(events.find((event) => event.description === 'Delivery successful.')).toMatchObject({ time: '2023-12-31T17:10:00+08:00',
      time_zone: 'Asia/Shanghai', time_zone_basis: 'place' });
    expect(events.find((event) => event.description === 'Pick-up was successful.')).toMatchObject({ time: '2023-12-07T13:18:00+01:00',
      time_zone: 'Europe/Berlin', time_zone_basis: 'place' });
  });
});

describe('iBuy Logistics status vocabulary', () => {
  it('records every status the map knows with the stage it gives, and the step it leaves without one', () => {
    for (const entry of statuses.entries as { wording: string; stage?: string; unmapped?: boolean }[]) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(ibuyStage(entry.wording), entry.wording).toEqual(entry.unmapped ? null : { stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'ibuy-logistics', providerCode: null, description: '待出库' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'ibuy-logistics', providerCode: null, description: '完成' })).toMatchObject({ kind: 'intentional_gap' });
  });
});
