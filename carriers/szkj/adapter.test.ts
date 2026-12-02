import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSzkjNumber, parseSzkjReply, SzkjTracker } from './adapter.js';

// A made-up number, and the tracker's answer for a number it holds no route under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"msg":"","error":1,"html":""}';
const row = (dates: string, content: string, nums = UNKNOWN, waybill = 'REF0000001') => ({ nums, waybill, dates, content });
const answer = (html: unknown) => JSON.stringify({ msg: '', error: 0, html });
// A synthetic found reply in the shape the tracking page reads: a group of rows per waybill, each with its waybill
// and reference numbers, time and text.
const FOUND = answer({ 0: { 0: row('2026-11-20 08:15:00', 'Delivered, LOS ANGELES CA'), 1: row('2026/11/18 9:05', '已到达<br>洛杉矶'),
  2: row('2026-11-17', '深圳仓 &amp; 已收货') } });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Suzhen Technology', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['速臻科技', 'SJKJ']) expect(carrierIdFromName(name), name).toBe('szkj');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('szkj');
  });

  it('asks the lookup as its tracking page does, and reads error 1 with no group as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://www.szkj18.com/hwc_track.php');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `act=sreach&info=${UNKNOWN}&info_type=0`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: 'http://www.szkj18.com/hwc_track.php' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the waybill’s rows newest first on their wall clocks or days', () => {
    const result = parseSzkjReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, LOS ANGELES CA',
      last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'Delivered, LOS ANGELES CA'],
      ['2026-11-18T09:05:00', '已到达 洛杉矶'],
      ['2026-11-17', '深圳仓 & 已收货'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('reads the group of the number asked by waybill or reference, turns rows that come oldest first around, and drops repeats', () => {
    const other = [row('2026-11-25 10:00', 'Delivered', 'TEST0000000002', 'REF2')];
    const mine = [row('2026-11-17 17:30', 'Received', 'SZ0000001', UNKNOWN), row('2026-11-17 17:30', 'Received', 'SZ0000001', UNKNOWN),
      row('2026-11-18 09:05', ' '), row('2026-11-19 08:00', 'Departed')];
    const result = parseSzkjReply(answer([other, mine]), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['Departed', 'Received']);
  });

  it('reads a waybill whose rows carry no text as listed without a history', () => {
    expect(() => parseSzkjReply(answer([[row('2026-11-20 08:15', '')]]), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads a failure, another number’s group or a malformed reply as not found', () => {
    const read = (body: string) => () => parseSzkjReply(body, UNKNOWN);
    expect(read('{"msg":"系统繁忙","error":1,"html":""}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"msg":"","error":2,"html":""}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer([[row('2026-11-20 08:15', 'x', 'TEST0000000002', 'REF2')]]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(''))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(['x']))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([['x']]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([[row('20/11/2026 08:15', 'x')]]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([[row('2026-02-30 08:15', 'x')]]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"msg":"","html":""}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new SzkjTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&info=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSzkjNumber('sz 123 456 789')).toBe('SZ123456789');
  });
});
