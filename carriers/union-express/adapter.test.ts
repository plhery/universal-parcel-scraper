import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseUnionExpressReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withData = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const TOKEN = '0123456789abcdef0123456789abcdef';
const inquiryPage = () => new Response(`<html><head><meta name="csrf-token" content="${TOKEN}"></head><body></body></html>`, {
  status: 200, headers: [['content-type', 'text/html'], ['set-cookie', 'web_global_lang=zh-cn; path=/'], ['set-cookie', 'PHPSESSID=session0001; path=/']],
});
const site = (lookup: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === PAGE ? inquiryPage() : lookup()));

describe('Union Express', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by its own wording and the shared rules', () => {
    const result = parseUnionExpressReply(found);
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-14T15:53:32', 'EXAMPLE CITY', '已递送', 'delivered'],
      ['2026-03-14T11:18:00', 'EXAMPLE CITY', '抵达设施', 'in_transit'],
      ['2026-03-13T17:59:00', 'Example Hub', '离开设施', 'in_transit'],
      ['2026-03-13T13:16:43', 'Example Hub', 'UPS 设施处理', 'in_transit'],
      ['2026-03-07T09:34:00', undefined, '航班已飞', 'in_transit'],
      ['2026-03-05T10:51:00', undefined, '航班延误今天飞', undefined],
      ['2026-03-02T10:00:00', '福永仓库', '已发出', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已递送', last_update: null, last_update_local: '2026-03-14T15:53:32', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(statusMap.stage(null, '已递送')).toBe('delivered');
  });

  it('keeps a stated offset as an instant and leaves wording its map does not hold to the shared rules', () => {
    const result = parseUnionExpressReply(withData({ trackItems: [
      { time: '2026-03-14T10:32:05+08:00', description: '清关中', location: '' },
      { time: '2026-03-12 08:00', description: '预计3号航班', location: null },
    ] }));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'wording:language',
      last_update: '2026-03-14T02:32:05.000Z', last_status_text: '清关中' });
    expect(result.events![1]).toMatchObject({ local_time: '2026-03-12T08:00:00', description: '预计3号航班' });
    expect(result.events![1]).not.toHaveProperty('stage');
  });

  it('reads a reply without scans as not found, scans without wording as no history, and a refusal as inconclusive', () => {
    expect(() => parseUnionExpressReply(missing)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseUnionExpressReply(withData({ trackItems: [] }))).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseUnionExpressReply(withData({ trackItems: [{ time: '2026-03-14 10:00:00', description: ' ', location: 'X' }] })))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseUnionExpressReply(JSON.stringify({ code: 0, msg: '请输入单号！', data: '' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseUnionExpressReply(JSON.stringify({ code: 302, msg: '', data: { url: '/login' } }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 1, data: '' }), withData({ trackItems: {} }), withData({ trackItems: ['x'] }),
      withData({ trackItems: [{ time: '14/03/2026 10:32', description: '已发出' }] }),
      withData({ trackItems: [{ time: '2026-02-30 10:32:00', description: '已发出' }] })]) {
      expect(() => parseUnionExpressReply(body), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the inquiry page and posts the number alone with its token and session, as the page does', async () => {
    const fetcher = site(() => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ctgzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('CTGZZ00000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(PAGE);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-CSRF-TOKEN': TOKEN, Cookie: 'web_global_lang=zh-cn; PHPSESSID=session0001' } });
    expect([...(init!.body as FormData).entries()]).toEqual([['order_sn', 'CTGZZ00000001']]);
    await expect(adapter(environment(site(() => new Response(found, { status: 200 })))).recognize!('CTG2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['CTG20260302;0001', 'ABCDEFGH', 'CT1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('treats a page without its token, a page instead of the lookup and another HTTP answer as an unavailable site', async () => {
    const throttled = site(() => new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'CTG2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const lookup of [() => new Response('', { status: 404 }), () => new Response('', { status: 302, headers: { location: '/' } }),
      () => new Response('<!DOCTYPE html><html></html>', { status: 200 })]) {
      await expect(adapter(environment(site(lookup))).track({ number: 'CTG2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
    }
    const blocked = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<html><body>blocked</body></html>', { status: 200 }));
    await expect(adapter(environment(blocked)).track({ number: 'CTG2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
    expect(blocked.mock.calls.every(([url]) => String(url) === PAGE)).toBe(true);
  });
});
