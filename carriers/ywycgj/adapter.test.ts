import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YICHENG } from './adapter.js';
import { niumaiLookupUrl, NiumaiTracker, normalizeNiumaiNumber, parseNiumaiReply } from './niumai.js';

// A made-up number, and the API's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":101,"message":"对象不存在"}';
const row = (happened_at: string, detail: string, place = '') => ({ happened_at, place, detail });
const answer = (waybill: Record<string, unknown>) => JSON.stringify({ code: 0, message: 'ok', data: { no: UNKNOWN, tag_no: 'YC0000001', ...waybill } });
// A synthetic found reply in the shape the tracking page reads: a waybill with its numbers, status and rows newest
// first, their times as instants.
const FOUND = answer({ status: 6, goods_count: 1, trace_at: '2026-11-20T00:15:00.000Z', traces: [
  row('2026-11-20T00:15:00.000Z', 'Delivered, front door', 'LOS ANGELES, CA'),
  row('2026-11-18T09:05:00+08:00', 'Departed from origin airport', 'YIWU'),
  row('2026-11-17T09:30:00.000Z', '义乌仓已收货'),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Yicheng International on Niumai’s order system', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['易丞国际', 'YCGJCN', 'Yicheng International']) expect(carrierIdFromName(name), name).toBe('ywycgj');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('ywycgj');
  });

  it('asks the API as the tracking page does, and reads code 101 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://47.110.254.43:3000/api/traces/${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'http://www.ywycgj.cn:8080/track.html' } });
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty('body');
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first with their places, keeping the instants they state', () => {
    const result = parseNiumaiReply(FOUND, UNKNOWN, YICHENG);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, front door',
      last_update: '2026-11-20T00:15:00.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map((event) => [event.time, event.description, event.location])).toEqual([
      ['2026-11-20T00:15:00.000Z', 'Delivered, front door', 'LOS ANGELES, CA'],
      ['2026-11-18T01:05:00.000Z', 'Departed from origin airport', 'YIWU'],
      ['2026-11-17T09:30:00.000Z', '义乌仓已收货', undefined],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('local_time');
  });

  it('keeps a time without an offset as a wall clock, turns rows that come oldest first around, drops repeats, and stages by status when no row does', () => {
    const rows = [row('2026-11-17 17:30:00', 'Package information'), row('2026-11-17 17:30:00', 'Package information'), row('2026-11-19 08:00', 'Package information')];
    const result = parseNiumaiReply(JSON.stringify({ code: 0, data: { no: 'YC0000001', ref_no: UNKNOWN, status: 9, traces: rows } }), UNKNOWN, YICHENG);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-11-19T08:00:00', '2026-11-17T17:30:00']);
    expect(result).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map', last_update: null, last_update_local: '2026-11-19T08:00:00' });
    expect(parseNiumaiReply(answer({ status: 5, traces: rows }), UNKNOWN, YICHENG)).not.toHaveProperty('current_stage');
  });

  it('reads a waybill with no row yet as listed without a history', () => {
    for (const waybill of [{ status: 0 }, { traces: [] }, { traces: null }, { traces: [row('2026-11-20 08:00', ' ')] }]) {
      expect(() => parseNiumaiReply(answer(waybill), UNKNOWN, YICHENG)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads a failure, another number’s waybill or a malformed reply as not found', () => {
    const read = (body: string) => () => parseNiumaiReply(body, UNKNOWN, YICHENG);
    expect(read('{"code":401,"message":"未授权"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":0,"data":{"no":"TEST0000000002","traces":[]}}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":0,"data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":0,"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"message":"x"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: [row('2026-11-20', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: [row('2026-02-30 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ traces: [row('2026-13-01T08:15:00Z', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('Not Found', { status: 404 }));
    await expect(new NiumaiTracker(YICHENG, { fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for, and refuses an invalid API base', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}/../x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeNiumaiNumber('yc 123 456', 'Yicheng International')).toBe('YC123456');
    expect(() => niumaiLookupUrl({ ...YICHENG, api: 'http://47.110.254.43:3000/' }, UNKNOWN)).toThrow(TypeError);
  });
});
