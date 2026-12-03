import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YXL_COMPANY, YXL_LOOKUP } from './adapter.js';
import { normalizeYxlNumber, parseYxl } from './parser.js';

// The synthetic shipment follows the tracking page's layout; no YXL Logistics number is public.
const NUMBER = 'YX0000000001';

type Entry = Record<string, unknown> & { podList: Record<string, unknown>[] };
type Reply = { data: Entry[] } & Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const entry = () => fixture('waybill').data[0]!;
const replyOf = (...data: Record<string, unknown>[]) => ({ code: '0', data, msg: '请求成功', solution: '请求成功' });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('YXL Logistics numbers', () => {
  it('takes letters, digits and hyphens', () => {
    expect(normalizeYxlNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'YX01', 'ABCDEFGH', 'YX00000!1', 'X'.repeat(41) + '1']) {
      expect(() => normalizeYxlNumber(other), other).toThrow('5 to 40 letters, digits and hyphens');
    }
  });
});

describe('YXL Logistics tracking adapter', () => {
  it('posts the number with the firm’s code, as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('waybill')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(YXL_LOOKUP);
    expect(String(url)).toBe('https://tms.yxlg.com/ord/order/guest/pod');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(JSON.parse(String(init!.body))).toEqual({ company: YXL_COMPANY, trackNoList: [NUMBER] });
    expect(carrier(fetcher)).toMatchObject({ id: 'yuexi-logistics', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads an entry holding only the firm’s message as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    const number = fixture('not-found').data[0]!.trackNo as string;
    await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, checks, error pages and redirects apart from a missing shipment', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: NUMBER }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><script>var acw_sc__v2="x"</script></html>', { headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html>502 Bad Gateway</html>', { status: 502 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<!doctype html><title>YXL</title>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ code: '500', msg: '系统异常', data: null }))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('YXL Logistics replies', () => {
  it('reads the page’s layout: the order’s state, rows at their instant with their station, newest first', () => {
    const result = parseYxl(fixture('waybill'), NUMBER);
    expect(result).toEqual({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: expect.any(String),
      last_status_text: '派送中', last_update: '2026-11-28T00:15:00.000Z', expected_delivery: null, destination_country: 'MY',
      events: expect.any(Array),
    });
    expect(result.events).toHaveLength(5);
    expect(result.events![0]).toMatchObject({ time: '2026-11-28T00:15:00.000Z', description: '派送中', location: 'Kuala Lumpur', stage: 'out_for_delivery' });
    expect(result.events![4]).toMatchObject({ time: '2026-11-20T03:10:00.000Z', description: '仓库已收货', location: '深圳' });
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
  });

  it('stages by the rows when the order’s state is missing or unread', () => {
    for (const orderState of [undefined, '状态未知']) {
      const result = parseYxl(replyOf({ ...entry(), orderState }), NUMBER);
      expect(result.current_stage, orderState).toBe('out_for_delivery');
    }
  });

  it('answers a shipment without rows by its state alone', () => {
    expect(parseYxl(replyOf({ ...entry(), orderState: '运输中', podList: [], lastPodDatetime: null }), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_update: null, summary_only: true, events: [] });
    expect(() => parseYxl(replyOf({ trackNo: NUMBER, podList: [] }), NUMBER)).toThrow('without a state or rows');
  });

  it('answers only for the number asked', () => {
    expect(() => parseYxl(replyOf({ ...entry(), trackNo: 'YX0000000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYxl(replyOf(), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseYxl(replyOf({ ...entry(), trackNo: 'YX0000000002' }, entry()), NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { code: '0', data: {} }, replyOf({ ...entry(), podList: {} }), replyOf({ ...entry(), podList: [1] }),
      replyOf({ ...entry(), podList: [{ podDatetime: '2026-11-28 08:15', podStatusRemark: '派送中' }] }),
      replyOf({ ...entry(), podList: [{ podDatetime: 1_795_824_900, podStatusRemark: '派送中' }] })]) {
      expect(() => parseYxl(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});
