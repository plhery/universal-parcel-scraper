import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, EUROPAI } from './adapter.js';
import { normalizeYutengNumber, parseYutengReply, yutengLookupUrl, YutengTracker } from './yuteng.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '[]';
const row = (zztm: string, guiji: string) => ({ zztm, guiji });
const waybill = (details: unknown[], change: Record<string, unknown> = {}) => ({ packno: UNKNOWN, supcode: 'REF12345',
  zycode: '1Z0000000000000001|TN0000000001', deliveryday: '5', jcnt: 2, pol: '广州', pod: 'Neuss', kdzt: '已发货',
  qsurl: null, qsurl2: null, gpsno: null, details, childOrder: [], ...change });
// A synthetic found reply in the shape the tracking page reads: rows newest first, each a wall clock and a text.
const FOUND = JSON.stringify([waybill([
  row('2026-11-20 08:15:00', '已发货，离开深圳'),
  row('2026/11/18 9:05', 'Received at the warehouse'),
  row('2026-11-17 17:30:12', '订单创建'),
])]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Europai on 宇腾’s member system', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Europai', 'Europai Logistic & Transport GmbH']) expect(carrierIdFromName(name), name).toBe('europai');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('europai');
  });

  it('posts the number to the firm’s API as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://8.218.8.156:8009/cms/tracking');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      body: `{"order_numbers":["${UNKNOWN}"],"uuid":""}`,
      headers: { 'Content-Type': 'application/json;charset=UTF-8', Referer: 'http://tghcms.yutengsoft.cc/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the waybill’s rows newest first on their wall clocks, staged by the shared wording rules', () => {
    const result = parseYutengReply(FOUND, UNKNOWN, EUROPAI);
    expect(result).toMatchObject({ last_status_text: '已发货，离开深圳', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', '已发货，离开深圳'],
      ['2026-11-18T09:05:00', 'Received at the warehouse'],
      ['2026-11-17T17:30:12', '订单创建'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
    expect(JSON.stringify(result)).not.toMatch(/REF12345|1Z0000000000000001|广州|Neuss/u);
  });

  it('names the courier and the signer a row names', () => {
    const result = parseYutengReply(JSON.stringify([waybill([row('2026-11-21 10:00:00', '快件已签收，签收人：张三'),
      row('2026-11-21 08:00:00', '快件正在派送中，派送员：李四，电话：13800000000')])]), UNKNOWN, EUROPAI);
    expect(result).toMatchObject({ signed_by: '张三', courier_name: '李四', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/张三|李四|13800000000/);
  });

  it('turns rows that come oldest first around, and drops repeated and empty rows', () => {
    const rows = [row('2026-11-17 17:30:12', '订单创建'), row('2026-11-17 17:30:12', '订单创建'), row('2026-11-18 09:05:00', ''),
      row('2026-11-20 08:15:00', '已签收')];
    const result = parseYutengReply(JSON.stringify([waybill(rows)]), UNKNOWN, EUROPAI);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '订单创建']);
    expect(result.current_stage).toBe('delivered');
  });

  it('finds the waybill by its customer or transfer number and a piece by its own, and refuses a reply for others', () => {
    const rows = [row('2026-11-20 08:15:00', 'In transit')];
    const other = waybill(rows, { packno: 'EU000000001', supcode: 'X1', zycode: '' });
    expect(parseYutengReply(JSON.stringify([other, waybill(rows, { packno: 'EU000000002', supcode: UNKNOWN })]), UNKNOWN, EUROPAI).events).toHaveLength(1);
    expect(parseYutengReply(JSON.stringify([waybill(rows, { packno: 'EU000000002' })]), 'TN0000000001', EUROPAI).events).toHaveLength(1);
    const pieces = [{ childorderno: 'EU000000002-1', zycode: '', kdzt: '已签收', details: [row('2026-11-21 10:00:00', '已签收')] }];
    expect(parseYutengReply(JSON.stringify([waybill(rows, { packno: 'EU000000002', childOrder: pieces })]), 'EU000000002-1', EUROPAI))
      .toMatchObject({ last_status_text: '已签收', current_stage: 'delivered' });
    expect(() => parseYutengReply(JSON.stringify([other]), UNKNOWN, EUROPAI)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('never reads a failed, locked or malformed reply as not found', () => {
    const read = (body: string) => () => parseYutengReply(body, UNKNOWN, EUROPAI);
    expect(read(JSON.stringify({ code: 10030, message: '参数错误', request: 'POST /cms/tracking' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(JSON.stringify([{ lock: true, msg: '查询过于频繁' }]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(JSON.stringify({ data: [] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([waybill([row('1763600000000', 'x')])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([waybill([row('2026-02-30 08:15:00', 'x')])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([waybill([])]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(JSON.stringify([waybill([], { details: null })]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"code":10030,"message":"请求体不可为空"}', { status: 400 }));
    await expect(new YutengTracker(EUROPAI, { fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for, and refuses an API base it cannot address', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN};${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeYutengNumber('eu-12 345', 'Europai')).toBe('EU-12345');
    expect(() => yutengLookupUrl({ ...EUROPAI, api: 'http://8.218.8.156:8009' })).toThrow(TypeError);
    expect(() => yutengLookupUrl({ ...EUROPAI, api: 'http://8.218.8.156:8009/cms/' })).toThrow(TypeError);
  });
});
