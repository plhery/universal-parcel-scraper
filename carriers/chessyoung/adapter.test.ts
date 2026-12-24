import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ChessYoungTracker, normalizeChessYoungNumber, parseChessYoungReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A made-up number; the tracker's answer for it, and a synthetic found reply in the shape the page reads.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = fixture('not-found.json');
const FOUND = fixture('found.json');
const rows = (...data: unknown[]) => JSON.stringify({ code: '200', message: '', data });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ChessYoung International', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['ChessYoung', 'ChessYoung International', '棋洋国际']) expect(carrierIdFromName(name), name).toBe('chessyoung');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('chessyoung');
  });

  it('asks for the number as the page does and reads the tracker’s not-found message as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://route.chessyoung.com/Home/GetRoute?QYCode=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on the wall clock they give', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.time, event.description])).toEqual([
      ['2026-11-21T18:40:12', undefined, '已签收'],
      ['2026-11-20T14:05:00', undefined, '清关完成'],
      ['2026-11-18T09:30:00', undefined, '包裹已到达香港仓'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null,
      last_update_local: '2026-11-21T18:40:12', last_status_text: '已签收', receiver_address: '深圳' });
  });

  it('keeps a destination the rows agree on, as the country when it is one', () => {
    const to = (...destinations: unknown[]) => parseChessYoungReply(rows(...destinations.map((destination, hour) => ({ destination, createDate: `2026-11-21 1${hour}:00:00`, detail: '清关完成' }))), UNKNOWN);
    expect(to('深圳', '')).toMatchObject({ receiver_address: '深圳' });
    expect(to('中国', '中国')).toMatchObject({ destination_country: 'CN' });
    expect(to('中国')).not.toHaveProperty('receiver_address');
    expect(to('深圳', '广州')).not.toHaveProperty('receiver_address');
    expect(to(null, {})).not.toHaveProperty('receiver_address');
  });

  it('keeps an instant written with an offset, and reads a reply without rows as no history', () => {
    const offset = parseChessYoungReply(rows({ destination: '', createDate: '2026-11-21T18:40:12+08:00', detail: 'In transit' }), UNKNOWN);
    expect(offset.events![0]).toMatchObject({ time: '2026-11-21T10:40:12.000Z' });
    expect(offset.events![0]!.local_time).toBeUndefined();
    expect(() => parseChessYoungReply(rows(), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('never reads another refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseChessYoungReply(body, UNKNOWN);
    expect(read('{"code":"400","message":"参数错误","data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":"500","message":"找不到该单号信息！","data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":"200","message":"","data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(rows({ createDate: 'yesterday', detail: '清关完成' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(rows({ createDate: '2026-02-30 10:00:00', detail: '清关完成' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('Service Unavailable', { status: 503 }));
    await expect(new ChessYoungTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['T1', 'TEST&0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeChessYoungNumber('qy 2026 0001')).toBe('QY20260001');
  });
});
