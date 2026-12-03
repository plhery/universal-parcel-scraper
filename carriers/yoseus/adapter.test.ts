import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { ACCEPT_LANGUAGE, adapter, LOOKUP } from './adapter.js';
import { parseYoseusReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withList = (list: unknown) => JSON.stringify({ ...reply, data: { ...reply.data, list } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Yousheng International Express', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by the shared wording rules', () => {
    const result = parseYoseusReply(found, ' ys2026030200001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-14T10:32:05', '已签收，签收人：本人', 'delivered'],
      ['2026-03-14T07:05:41', '派送中', 'out_for_delivery'],
      ['2026-03-09T15:20:00', '清关完成', 'in_transit'],
      ['2026-03-05T09:12:00', 'Shipment information received', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收，签收人：本人',
      last_update: null, last_update_local: '2026-03-14T10:32:05', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    const instant = parseYoseusReply(withList([{ time: '2026-03-14T10:32:05-07:00', status: 'In transit' }]), 'YS2026030200001');
    expect(instant).toMatchObject({ last_update: '2026-03-14T17:32:05.000Z', last_status_text: 'In transit' });
  });

  it('reads its no-such-number answer as not found, an empty list as no history and another answer as inconclusive', () => {
    expect(() => parseYoseusReply(missing, 'YSZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYoseusReply(withList([]), 'YS2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseYoseusReply(JSON.stringify({ code: 0, msg: '参数错误', data: [] }), 'YS2026030200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYoseusReply(JSON.stringify({ code: 1, msg: 'ok', data: { code: '-2', message: '系统繁忙' } }), 'YS2026030200001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 1, data: [] }), withList({}), withList(['x']),
      withList([{ time: '14/03/2026 10:32', status: 'In transit' }]), withList([{ time: '2026-02-30 10:32:00', status: 'In transit' }])]) {
      expect(() => parseYoseusReply(body, 'YS2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number as the tracking dialog does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'yszz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('YSZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?order_no=YSZZ00000001`);
    expect(init).toMatchObject({ method: 'GET' });
    // fetch's own `Accept-Language: *` makes the service fail.
    expect(new Headers(init!.headers).get('Accept-Language')).toBe(ACCEPT_LANGUAGE);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('YS2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['YS2026&order_no=1', 'ABCDEFGH', 'YS1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'YS2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'YS2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
