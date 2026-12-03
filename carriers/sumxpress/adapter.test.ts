import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, SUMXPRESS_LOOKUP } from './adapter.js';
import { normalizeSumxpressNumber, parseSumxpress } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic order follows the query page's layout; no Sumxpress number is public.
const NUMBER = 'SM0000000001';

type Order = Record<string, unknown> & { tbxTrackingRecord: Record<string, unknown>[] };
type Reply = { data: Order[] } & Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const order = () => fixture('order').data[0]!;
const replyOf = (...data: Record<string, unknown>[]) => ({ requestId: 'x', code: 200, msg: '查询成功', data });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Sumxpress numbers', () => {
  it('takes letters, digits and hyphens', () => {
    expect(normalizeSumxpressNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'SM01', 'ABCDEFGH', 'SM00000!1', 'X'.repeat(41) + '1']) {
      expect(() => normalizeSumxpressNumber(other), other).toThrow('5 to 40 letters, digits and hyphens');
    }
  });
});

describe('Sumxpress tracking adapter', () => {
  it('posts the number as the page does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('order')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(SUMXPRESS_LOOKUP);
    expect(String(url)).toBe('https://oms.sumxpress.com/api/v1/query-tracking2');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(JSON.parse(String(init!.body))).toEqual({ ids: [NUMBER] });
    expect(carrier(fetcher)).toMatchObject({ id: 'sumxpress', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, checks, error pages and redirects apart from a missing order', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: NUMBER }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><script>var acw_sc__v2="x"</script></html>', { headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html>502 Bad Gateway</html>', { status: 502 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<!doctype html><div id="app"></div>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ code: 4000002, msg: 'invalid parameter', status: 'error', data: null }))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('Sumxpress replies', () => {
  it('reads the page’s layout: the order’s state, rows at their instant with their place, newest first, without withdrawn rows', () => {
    const result = parseSumxpress(fixture('order'), NUMBER);
    expect(result).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', provider_code: 'transporting',
      last_status_text: 'In transit to the delivery depot', last_update: '2026-11-25T03:20:00.000Z', expected_delivery: null,
      events: expect.any(Array),
    });
    expect(result.events).toHaveLength(5);
    expect(result.events![0]).toMatchObject({ time: '2026-11-25T03:20:00.000Z', location: 'Sydney', provider_code: 'transporting', stage: 'in_transit' });
    expect(result.events![4]).toMatchObject({ time: '2026-11-20T02:05:00.000Z', location: 'Shenzhen', provider_code: 'received', stage: 'accepted' });
    expect(result.events!.some((event) => event.description === '航班已到达 Flight arrived')).toBe(false);
  });

  it('keeps a wall clock written without an offset', () => {
    const rows = order().tbxTrackingRecord.map((row) => ({ ...row, operatedAt: String(row.operatedAt).slice(0, 19).replace('T', ' ') }));
    const result = parseSumxpress(replyOf({ ...order(), updatedAt: null, tbxTrackingRecord: rows }), NUMBER);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-11-25T14:20:00' });
    expect(result.events![0]).toMatchObject({ local_time: '2026-11-25T14:20:00' });
    expect(result.events![0]!.time).toBeUndefined();
  });

  it('stages by the rows when the order’s state is not one the page names', () => {
    const rows = [...order().tbxTrackingRecord, { state: 'signed', action: 'Delivered', location: 'Sydney', operatedAt: '2026-11-26T10:00:00+11:00' }];
    expect(parseSumxpress(replyOf({ ...order(), state: 'signed', tbxTrackingRecord: rows }), NUMBER))
      .toMatchObject({ current_stage: 'delivered', provider_code: 'signed', last_status_text: 'Delivered' });
  });

  it('finds the order under any of its numbers, and only one order', () => {
    expect(parseSumxpress(fixture('order'), 'REF-0000001')).toMatchObject({ current_stage: 'in_transit' });
    expect(() => parseSumxpress(replyOf({ ...order(), orderNo: 'SM0000000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSumxpress(replyOf(order(), { ...order(), orderNo: 'SM0000000002' }), 'REF-0000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('answers an order without rows by its state alone', () => {
    expect(parseSumxpress(replyOf({ ...order(), state: 'received', tbxTrackingRecord: null }), NUMBER))
      .toMatchObject({ current_stage: 'accepted', summary_only: true, events: [] });
    expect(() => parseSumxpress(replyOf({ ...order(), state: 'other', tbxTrackingRecord: [] }), NUMBER)).toThrow('without a known state or rows');
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { code: 200, data: {} }, replyOf({ ...order(), tbxTrackingRecord: {} }), replyOf({ ...order(), tbxTrackingRecord: [1] }),
      replyOf({ ...order(), tbxTrackingRecord: [{ state: 'transporting', action: 'x', operatedAt: '25/11/2026 14:20' }] }),
      replyOf({ ...order(), tbxTrackingRecord: [{ state: 'transporting', action: 'x', operatedAt: '2026-02-30T14:20:00Z' }] })]) {
      expect(() => parseSumxpress(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Sumxpress statuses', () => {
  it('maps each state the page names', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'sumxpress', providerCode: entry.code, description: entry.wording })).toMatchObject({ stage: entry.stage });
    }
    expect(statusMap.stage('deleted', 'deleted')).toBeUndefined();
  });
});
