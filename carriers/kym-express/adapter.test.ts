import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, KymExpressTracker, normalizeKymExpressNumber, parseKymExpressReply } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":0,"data":[],"error":"success"}';
// A synthetic found reply in the shape the tracking page reads: rows newest first, each a wall clock and its text.
const FOUND = JSON.stringify({ code: 0, error: 'success', data: [{ waybill_no: UNKNOWN, status_name: '运输中', transport_type: '空派', trajectory: [
  { time: '2026-11-20 08:15:00', msg: '国际发货放行 - 进口' },
  { time: '2026-11-17 17:30', msg: '已入库' },
] }] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('KYM Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['KYM Express', '跨运马']) expect(carrierIdFromName(name), name).toBe('kym-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('kym-express');
  });

  it('asks its own host as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://wl.kymexpress.com/index/Index/trajectoryOrderDetail');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `order_number%5B%5D=${UNKNOWN}`, redirect: 'manual',
      headers: { Origin: 'https://track.kymexpress.com', Referer: `https://track.kymexpress.com/?track=${UNKNOWN}` } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the waybill’s rows newest first on their wall clocks', () => {
    const result = parseKymExpressReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: '国际发货放行 - 进口', last_update: null, last_update_local: '2026-11-20T08:15:00' });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', '国际发货放行 - 进口'], ['2026-11-17T17:30:00', '已入库']]);
  });

  it('never reads a failure or another waybill as not found, and sends nothing for an invalid number', async () => {
    expect(() => parseKymExpressReply('{"code":1,"data":[]}', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseKymExpressReply(FOUND, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new KymExpressTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const fetcher = vi.fn<typeof fetch>();
    await expect(adapter(environment(fetcher)).track({ number: 'TEST' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeKymExpressNumber('s 947 2027')).toBe('S9472027');
  });
});
