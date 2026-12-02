import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeTclogxNumber, parseTclogxReply, TclogxTracker } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":0,"data":[],"error":"success"}';
const item = (trajectory: unknown[], waybill = UNKNOWN) => ({ waybill_no: waybill, status_name: '运输中', transport_type: 1, trajectory });
const answer = (items: unknown[]) => JSON.stringify({ code: 0, data: items, error: 'success' });
// A synthetic found reply in the shape the tracking page reads: rows newest first, each a wall clock and its text.
const FOUND = answer([item([
  { time: '2026-11-20 08:15:00', msg: '【洛杉矶】已到达目的港' },
  { time: '2026/11/18 9:05', msg: '【广州】航班已起飞' },
  { time: '2026-11-17 17:30:12', msg: 'Received at the Guangzhou warehouse' },
])]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tclogx', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Tclogx', '唐朝物流']) expect(carrierIdFromName(name), name).toBe('tclogx');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('tclogx');
  });

  it('asks the lookup as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://wl.tclogx.com/index/Index/trajectoryOrderDetail');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `order_number%5B%5D=${UNKNOWN}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { Referer: `https://track.tclogx.com/tracking.html?track=${UNKNOWN}` } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the waybill’s rows newest first on their wall clocks', () => {
    const result = parseTclogxReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: '【洛杉矶】已到达目的港', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', '【洛杉矶】已到达目的港'],
      ['2026-11-18T09:05:00', '【广州】航班已起飞'],
      ['2026-11-17T17:30:12', 'Received at the Guangzhou warehouse'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('picks the asked waybill, turns rows that come oldest first around, and drops repeated and empty rows', () => {
    const rows = [{ time: '2026-11-17 17:30:12', msg: '已入库' }, { time: '2026-11-17 17:30:12', msg: '已入库' },
      { time: '2026-11-18 09:05:00', msg: '' }, { time: '2026-11-20 08:15:00', msg: '已签收' }];
    const result = parseTclogxReply(answer([item([{ time: '2026-11-21 08:00:00', msg: 'x' }], 'TEST0000000002'), item(rows)]), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '已入库']);
    expect(result.current_stage).toBe('delivered');
  });

  it('reads a waybill with no row as listed without a history', () => {
    expect(() => parseTclogxReply(answer([item([])]), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads a failure, another waybill or a malformed reply as not found', () => {
    const read = (body: string) => () => parseTclogxReply(body, UNKNOWN);
    expect(read('{"code":1,"data":[],"error":"fail"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer([item([], 'TEST0000000002')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([{ ...item([]), trajectory: null }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([item([{ time: '1763600000', msg: 'x' }])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([item([{ time: '2026-02-30 08:15:00', msg: 'x' }])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([item(['x'])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new TclogxTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&order_number=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTclogxNumber('tc 123 456 789')).toBe('TC123456789');
  });
});
