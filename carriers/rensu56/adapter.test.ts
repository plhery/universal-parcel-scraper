import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { lanqiaoPageLookupUrl, lanqiaoPageUrl, normalizeLanqiaoPageNumber, parseLanqiaoPage } from '../xmlxswl/lanqiaoPage.js';
import { adapter, RENSU56 } from './adapter.js';
import { rensu56Stage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.json');
const notFound = fixture('not-found.txt');
const number = numbers.records[0]!.number;
const UNKNOWN = '2000000017';
const parse = (body: string, raw = number) => parseLanqiaoPage(body, raw, RENSU56);
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
  userAgent: 'SyntheticHost/1.0' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('Rensu Logistics numbers', () => {
  it('takes a waybill number in digits', () => {
    expect(normalizeLanqiaoPageNumber(' 204 2156 ', RENSU56.provider)).toBe(number);
    for (const raw of ['1234', 'RS2042156', `${number}/x`, '1'.repeat(19)]) {
      expect(() => normalizeLanqiaoPageNumber(raw, RENSU56.provider)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Rensu Logistics on Lanqiao\'s tracking platform', () => {
  it('sends the lookup the firm\'s page sends, under its company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(delivered));
    const instance = tracker(fetcher);
    expect(instance).toMatchObject({ id: 'rensu56', steps: ['direct', 'retry'], recordsSteps: true });
    const result = await instance.track({ number }, { budgetMs: 5000 });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lanqiaoPageLookupUrl('90875', number));
    expect(String(url)).toBe(`https://www.1008656.com/index.aspx?do=waybill&id=90875&keyword=${number}`);
    expect(lanqiaoPageUrl('90875', number)).toBe(`https://www.1008656.com/index.aspx?id=90875&keyword=${number}`);
    expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '回单已拍照回传', last_update: null, last_update_local: '2023-04-27', expected_delivery: null,
    });
  });

  it('reads the example newest first, each row dated by its day, at the place it starts with', () => {
    const { events = [] } = parse(delivered);
    expect(events.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2023-04-27', undefined, '回单已拍照回传', 'delivered'],
      ['2023-04-27', '厦门', '签收回单', 'delivered'],
      ['2023-04-25', undefined, '站点已安排送货', 'out_for_delivery'],
      ['2023-04-24', undefined, '预计明天旁晚到咸阳', undefined],
      ['2023-04-24', undefined, '已到西安了，在排队卸货', 'in_transit'],
      ['2023-04-22', undefined, '预计22号走车', undefined],
      ['2023-04-21', '厦门', '开单入库', 'accepted'],
      ['2023-04-21', '厦门', '分流出库', 'in_transit'],
    ]);
    expect(events.every((event) => event.time === undefined)).toBe(true);
  });

  it('stages every recorded wording and leaves the expected days open', () => {
    for (const entry of statuses.entries) {
      const sample = entry.wording.replaceAll('…', '某地');
      expect(rensu56Stage(sample)?.stage).toBe(entry.stage);
    }
    expect(statusMap.gaps.map((gap) => gap.wording)).toHaveLength(2);
    // Synthetic: a wording the map does not know falls to the shared rules.
    expect(rensu56Stage('货物已签收')?.stage).toBe('delivered');
  });

  it('reads the platform\'s notice for an unknown number as not found, and another number\'s notice as inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(notFound));
    await expect(tracker(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parse(notFound)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('does not take a refusal, a changed reply or a verification page for a missing shipment', async () => {
    expect(() => parse("{status:1,msg:'访问出错。*',")).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(delivered.replace('2023/4/25', '2023/2/30'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse('{"rows":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse('{"track":[]}')).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parse('<html><head><title>安全验证</title></head></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const challenged = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><head><title>Just a moment...</title></head></html>', 403));
    await expect(tracker(challenged).track({ number })).rejects.toMatchObject({ kind: 'challenge' });
    const limited = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 429));
    await expect(tracker(limited).track({ number })).rejects.toMatchObject({ kind: 'rate_limited' });
    const down = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><body>Runtime Error</body></html>', 500));
    await expect(tracker(down).track({ number })).rejects.toMatchObject({ kind: 'transport' });
  });
});
