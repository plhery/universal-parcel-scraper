import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeZengyuanNumber, parseZengyuanReply, ZengyuanTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A made-up number; the tracker's answer for it, and a synthetic found reply in the shape the site's script reads.
const UNKNOWN = 'TEST0000000001';
const COURIER = 'TEST0000000099';
const NOT_FOUND = fixture('not-found.json');
const FOUND = fixture('found.json');
const withEntry = (change: (entry: { order: Record<string, unknown>; list: unknown }) => unknown) => {
  const reply = JSON.parse(FOUND) as { data: Array<{ order: Record<string, unknown>; list: unknown }> };
  return JSON.stringify({ ...reply, data: reply.data.map(change) });
};
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Zengyuan International Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Zengyuan International Logistics', '增沅物流', '增沅国际物流']) expect(carrierIdFromName(name), name).toBe('zengyuan-logistics');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('zengyuan-logistics');
  });

  it('posts the number as the site does and reads 没有数据 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://zyhy.zygjwlgyl.com/api/hy_order_track.php');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(init.body as string)).toEqual({ order_sn: UNKNOWN });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first at their instants, with the entry number, weight and mode', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time, event.description])).toEqual([
      ['2025-11-22T06:00:00.000Z', '航班已抵达伊斯兰堡'],
      ['2025-11-20T04:00:00.000Z', '已安排航班出港'],
      ['2025-11-18T03:00:00.000Z', '货物已入库'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', last_update: '2025-11-22T06:00:00.000Z',
      canonical_tracking_number: UNKNOWN, weight_kg: 42.5, service_name: '空运' });
  });

  it('finds the shipment by the courier number it came in under, and reads one without rows as no history', () => {
    expect(parseZengyuanReply(FOUND, COURIER).canonical_tracking_number).toBe(UNKNOWN);
    expect(() => parseZengyuanReply(withEntry((entry) => ({ ...entry, list: [] })), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads a shipment for another number, a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseZengyuanReply(body, 'TEST0000000002');
    expect(read(FOUND)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"error":"F","content":"查询单号不能为空","data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"error":"X","content":"","data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseZengyuanReply(withEntry((entry) => ({ ...entry, list: [{ content: '运输中', dates: 'yesterday' }] })), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Server Error', { status: 500 }));
    await expect(new ZengyuanTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST,0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeZengyuanNumber('zy 2026 0001')).toBe('ZY20260001');
  });
});
