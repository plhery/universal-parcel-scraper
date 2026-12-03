import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, yhaLookupUrl } from './adapter.js';
import { normalizeYhaNumber, parseYha } from './parser.js';

// The synthetic waybill follows the tracking page's layout; no YHA number is public.
const NUMBER = 'YH0000000001';

type Entry = Record<string, unknown> & { result: Record<string, unknown>[] };
type Reply = { data: { list: Entry[] } } & Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const entry = () => fixture('waybill').data.list[0]!;
const replyOf = (...entries: Record<string, unknown>[]) => ({ code: 0, message: '操作成功', data: { list: entries }, success: true, fail: false });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('YHA Logistics numbers', () => {
  it('takes letters, digits and hyphens', () => {
    expect(normalizeYhaNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'YH01', 'ABCDEFGH', 'YH00000!1', 'X'.repeat(41) + '1']) {
      expect(() => normalizeYhaNumber(other), other).toThrow('5 to 40 letters, digits and hyphens');
    }
  });
});

describe('YHA Logistics tracking adapter', () => {
  it('asks the page’s lookup with the number as jobnos and noList', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('waybill')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(yhaLookupUrl(NUMBER));
    expect(String(url)).toBe(`https://www.yiwenjin.cn/system-service/api/trace/getTraceList?queryType=1&jobnos=${NUMBER}&noList=${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'yha', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads an entry without a manifest or a row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, checks, error pages and redirects apart from a missing waybill', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: NUMBER }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><script>var acw_sc__v2="x"</script></html>', { headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html>500 Internal Server Error</html>', { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('{', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ code: 500, message: '系统异常', data: null, success: false }))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('YHA Logistics replies', () => {
  it('reads the page’s layout: rows on their wall clock with their place, staged by their status', () => {
    const result = parseYha(fixture('waybill'), NUMBER);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: expect.any(String),
      last_status_text: 'Delivered, front door', last_update: null, last_update_local: '2026-11-27T14:20:00', expected_delivery: null,
      events: expect.any(Array),
    });
    expect(result.events).toHaveLength(4);
    expect(result.events![0]).toMatchObject({ local_time: '2026-11-27T14:20:00', location: 'Los Angeles, US', provider_code: '已签收', stage: 'delivered' });
    expect(result.events![3]).toMatchObject({ local_time: '2026-11-23T16:10:00', location: '深圳', description: '货物已入仓 Received at warehouse' });
  });

  it('turns an oldest-first list around', () => {
    const result = parseYha(replyOf({ ...entry(), result: [...entry().result].reverse() }), NUMBER);
    expect(result.events![0]).toMatchObject({ local_time: '2026-11-27T14:20:00' });
  });

  it('answers only a list with the one number asked', () => {
    expect(() => parseYha(replyOf(entry(), entry()), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYha(replyOf(), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('lists a manifest without rows as having no history', () => {
    expect(() => parseYha(replyOf({ manifestId: '1000000001', result: [] }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { code: 0, data: {} }, replyOf({ ...entry(), result: {} }), replyOf({ ...entry(), result: [1] }),
      replyOf({ ...entry(), result: [{ scanDatetime: '27/11/2026 14:20', remark: 'Delivered' }] }),
      replyOf({ ...entry(), result: [{ scanDatetime: '2026-02-30 14:20', remark: 'Delivered' }] })]) {
      expect(() => parseYha(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});
