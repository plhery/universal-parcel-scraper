import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, normalizeQuanjingNumber, parseQuanjingReply, QuanjingTracker } from './adapter.js';

// A made-up number, and the lookup's answers for a number the firm holds nothing under and for a short one, as it gave them.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":1002,"message":"单号不存在","data":[]}';
const TOO_SHORT = '{"code":1002,"message":"运单号长度不能小于 8"}';
// A synthetic reply in the shape the tracking page reads: the waybill's rows, each a time and a wording.
const found = (data: unknown[]) => JSON.stringify({ code: 0, message: 'success', data });
const ROWS = [
  { date: '2026-11-20 08:30:00', info: 'Arrived at destination country' },
  { date: '2026-11-24 14:05', info: 'Delivered' },
  { date: '2026/11/2', info: 'Order information received' },
  { date: '', info: 'Awaiting pickup' },
];
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Quanjing Supply Chain', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Quanjing Supply Chain', 'QuanJing Logistics', '权璟供应链']) expect(carrierIdFromName(name), name).toBe('quanjing-supply-chain');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('quanjing-supply-chain');
  });

  it('asks the lookup as its tracking page does, and reads "单号不存在" as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(LOOKUP);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"code":"${UNKNOWN}"}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { Origin: 'https://logistics.zjquanjing.com', Referer: 'https://logistics.zjquanjing.com/client/' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first as wall clocks, staged by the shared wording rules', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(found(ROWS)));
    const result = await new QuanjingTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-11-24T14:05:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.time])).toEqual([
      ['2026-11-24T14:05:00', 'Delivered', undefined],
      ['2026-11-20T08:30:00', 'Arrived at destination country', undefined],
      ['2026-11-02', 'Order information received', undefined],
    ]);
  });

  it('reads a waybill held without rows as having no history', () => {
    expect(() => parseQuanjingReply(found([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another refusal, a malformed reply or a block page as not found', () => {
    const read = (body: string) => () => parseQuanjingReply(body);
    expect(read(TOO_SHORT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":50008,"message":"Illegal token"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":0}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"message":"单号不存在"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([{ date: '2026-02-30 10:00', info: 'x' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([{ date: 'yesterday', info: 'x' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new QuanjingTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Bad Gateway</html>', { status: 502 }));
    await expect(new QuanjingTracker({ fetcher: gone }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'QJ12345', 'ABCDEFGHIJ', `${UNKNOWN}/1`, '1'.repeat(41), `${UNKNOWN},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeQuanjingNumber('qj 1234 5678')).toBe('QJ12345678');
  });
});
