import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeQyzwNumber, parseQyzwReply, QyzwTracker } from './adapter.js';

// A made-up number, and the system's answer for a number it does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"success":true,"message":null,"code":200,"result":[],"key":null,"timestamp":1796174743456}';
const row = (traceTime: string, traceName: string, remarks: string | null = null) => ({ traceName, traceTime, remarks });
const answer = (list: unknown[]) => JSON.stringify({ success: true, message: null, code: 200, result: { jobNo: 'QY0000001', list } });
// A synthetic found reply in the shape the tracking page reads: each row a status, its time and remarks.
const FOUND = answer([
  row('2026-11-17 17:30:12', '已入仓', '广州仓'),
  row('2026/11/18 9:05', '已开船', null),
  row('2026-11-20', '已到港', 'null'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('QYZW', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['QYZW', '勤燕泽巍']) expect(carrierIdFromName(name), name).toBe('qyzw');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('qyzw');
  });

  it('asks the forwarding system as its tracking page does, and reads an empty result as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://fms.yunwuyun.com/api/fms/bizTrace/getTraceList/${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'https://www.qyzw56.com/track.html' } });
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty('body');
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the job’s rows newest first on their wall clocks or days, with their remarks', () => {
    const result = parseQyzwReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: '已到港', last_update: null, last_update_local: '2026-11-20', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20', '已到港'],
      ['2026-11-18T09:05:00', '已开船'],
      ['2026-11-17T17:30:12', '已入仓: 广州仓'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('keeps rows that come newest first, and drops repeated and empty rows', () => {
    const rows = [row('2026-11-20 08:15:00', '已签收'), row('2026-11-17 17:30:12', '已入仓'), row('2026-11-17 17:30:12', '已入仓'),
      row('2026-11-18 09:05:00', '')];
    const result = parseQyzwReply(answer(rows), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '已入仓']);
    expect(result.current_stage).toBe('delivered');
  });

  it('reads a job with no row as listed without a history', () => {
    expect(() => parseQyzwReply(answer([]), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads a failure or a malformed reply as not found', () => {
    const read = (body: string) => () => parseQyzwReply(body, UNKNOWN);
    expect(read('{"success":false,"message":"error","code":500,"result":null}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"success":true,"result":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"success":true,"result":["x"]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('1763600000000', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-02-30 08:15:00', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(['x']))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"result":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"status":404,"error":"Not Found"}', { status: 404 }));
    await expect(new QyzwTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}/x`, `${UNKNOWN}?x=1`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeQyzwNumber('fba 15abc123')).toBe('FBA15ABC123');
  });
});
