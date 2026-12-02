import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYouyiexNumber, parseYouyiexReply, YouyiexTracker } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = `{"msg":"操作成功","code":200,"data":[[{"opDesc":"订单格式有误或当前邮件暂无轨迹信息！","traceNo":"${UNKNOWN}"}]],"serialNo":"0"}`;
const row = (opTime: string, opDesc: string, opOrgCity: string | null = null, traceNo = UNKNOWN) => ({ traceNo, opTime, opDesc, opOrgCity });
const answer = (rows: unknown[]) => JSON.stringify({ msg: '操作成功', code: 200, data: [rows], serialNo: '0' });
// A synthetic found reply in the shape the tracking page reads: rows oldest first, each a wall clock, its text and city.
const FOUND = answer([
  row('2026-11-17 17:30:12', '已收件', '南昌'),
  row('2026/11/18 9:05', '离开南昌，发往洛杉矶', '南昌'),
  row('2026-11-20 08:15:00', 'Arrived at the destination', 'Los Angeles'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Youyiex', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['youyiex', '邮易保税', '邮易仓']) expect(carrierIdFromName(name), name).toBe('youyiex');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('youyiex');
  });

  it('asks the lookup as its tracking page does, and reads the timeless no-track row and no rows as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://intl.youyiex.com/prod-api/api/queryTrack');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `waybillNo=${UNKNOWN}`, redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `http://track.youyiex.com/information.html?waybills=${UNKNOWN}` } });
    expect(() => parseYouyiexReply('{"msg":"操作成功","code":200,"data":[]}', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYouyiexReply(answer([]), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on their wall clocks, with their cities', () => {
    const result = parseYouyiexReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: 'Arrived at the destination', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-11-20T08:15:00', 'Arrived at the destination', 'Los Angeles'],
      ['2026-11-18T09:05:00', '离开南昌，发往洛杉矶', '南昌'],
      ['2026-11-17T17:30:12', '已收件', '南昌'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('keeps rows that come newest first, and drops repeated and empty rows', () => {
    const rows = [row('2026-11-20 08:15:00', '已签收'), row('2026-11-17 17:30:12', '已收件'), row('2026-11-17 17:30:12', '已收件'),
      row('2026-11-18 09:05:00', '')];
    const result = parseYouyiexReply(answer(rows), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '已收件']);
    expect(result.current_stage).toBe('delivered');
  });

  it('never reads a failure, another number’s rows or a malformed reply as not found', () => {
    const read = (body: string) => () => parseYouyiexReply(body, UNKNOWN);
    expect(read('{"msg":"系统繁忙","code":500,"data":null}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer([row('2026-11-20 08:15:00', '已签收', null, 'TEST0000000002')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([{ opDesc: '订单格式有误或当前邮件暂无轨迹信息！', traceNo: 'TEST0000000002' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('1763600000000', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-02-30 08:15:00', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-11-20 08:15:00', '')]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(answer(['x']))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"msg":"操作成功","code":200,"data":[[],[]]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('[]')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new YouyiexTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&waybillNo=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeYouyiexNumber('lx 000000000 cn')).toBe('LX000000000CN');
  });
});
