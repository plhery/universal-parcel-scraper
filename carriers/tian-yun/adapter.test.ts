import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeTianYunNumber, parseTianYunReply, TianYunTracker } from './adapter.js';

// A made-up number, and the store's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"result":0,"telephone":"","data":[]}';
const answer = (data: unknown) => JSON.stringify({ result: 1, telephone: '0123456789', data });
const row = (date: string, time: string, order_status: string, location = '', pod = '') => ({ date, time, order_status, location, pod,
  unix_time: 1_763_600_000 });
// A synthetic found reply in the shape the tracking page reads: rows newest first, each a date, a time, a text and a place.
const FOUND = answer([
  row('2026-11-20', '08:15:00', '已到达吉隆坡仓库', 'Kuala Lumpur', 'https://tianyun.com.my/image/pod/0001.jpg'),
  row('2026/11/18', '9:05', '已从广州发出', '广州'),
  row('2026-11-17', '17:30', '已入库'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tian Yun', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Tian Yun', 'Tianyun International', '天运']) expect(carrierIdFromName(name), name).toBe('tian-yun');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('tian-yun');
  });

  it('asks the store as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0]))
      .toBe(`https://tianyun.com.my/index.php?route=information/order_tracking/json&order_tracking_search=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Accept-Language': 'zh-CN,zh;q=0.9', Referer: 'https://tianyun.com.my/index.php?route=information/order_tracking' } });
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty('body');
    expect(() => parseTianYunReply('{"result":0,"telephone":"","data":{}}', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on their wall clocks, with their places, and keeps no telephone or photo', () => {
    const result = parseTianYunReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: '已到达吉隆坡仓库', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'Kuala Lumpur', '已到达吉隆坡仓库'],
      ['2026-11-18T09:05:00', '广州', '已从广州发出'],
      ['2026-11-17T17:30:00', undefined, '已入库'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
    expect(JSON.stringify(result)).not.toMatch(/0123456789|pod|0001\.jpg/u);
  });

  it('reads the store’s British dates and rows keyed by index', () => {
    const result = parseTianYunReply(answer({ 0: row('20/11/2026', '08:15', 'Delivered'), 1: row('18/11/2026', '09:05', 'In transit') }), UNKNOWN);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-11-20T08:15:00', '2026-11-18T09:05:00']);
    expect(result.current_stage).toBe('delivered');
  });

  it('turns rows that come oldest first around, and drops repeated and empty rows', () => {
    const rows = [row('2026-11-17', '17:30:12', '已入库'), row('2026-11-17', '17:30:12', '已入库'), row('2026-11-18', '09:05:00', ''),
      row('2026-11-20', '08:15:00', '已签收')];
    const result = parseTianYunReply(answer(rows), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '已入库']);
    expect(result.current_stage).toBe('delivered');
  });

  it('never reads a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseTianYunReply(body, UNKNOWN);
    expect(read('{"result":0,"telephone":""}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ a: row('2026-11-20', '08:15', 'x') }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('1763600000', '', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-02-30', '08:15', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('11/20/2026', '08:15', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-11-20', '', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-11-20', '08:15', '')]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new TianYunTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&route=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTianYunNumber('ty-1234 56789')).toBe('TY-123456789');
  });
});
