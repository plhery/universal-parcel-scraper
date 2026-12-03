import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, normalizeYltNumber, parseYltReply, YltTracker } from './adapter.js';

// A made-up number, and the lookup's answer for a number the system holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":200,"msg":"操作成功","data":[{"orderCode":"TEST0000000001","tracks":[],"latestTrack":{"id":null,"orderId":null,"orderCode":null,"orderBat":null,"orderStep":null,"orderDesc":"该订单暂无轨迹，请稍后查询。","createdTime":null},"result":false,"haveReceipt":null,"msg":"订单不存在"}],"ok":true}';
// Synthetic replies in the shape the track query reads: the order's entry and its tracks.
const track = (createdTime: string | null, orderDesc: string, id: number) => ({ id, orderId: 9, orderCode: UNKNOWN, orderBat: null, orderStep: id, orderDesc, createdTime });
const entry = (fields: Record<string, unknown> = {}) => ({ orderCode: UNKNOWN, result: true, haveReceipt: false, msg: null, tracks: [
  track('2026-11-02 10:15:00', 'Received at Guangzhou warehouse', 1),
  track('2026-11-24 14:05', '货物已派送并签收', 3),
  track('2026-11-10 22:40:00', 'Departed Guangzhou airport', 2),
  track(null, 'Awaiting delivery', 4),
], latestTrack: track('2026-11-24 14:05', '货物已派送并签收', 3), ...fields });
const found = (entries: unknown[]) => JSON.stringify({ code: 200, msg: '操作成功', data: entries, ok: true });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('YLT Global Cargo', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['YLT Global Cargo', '亿俐缇国际货运', '广州亿俐缇国际货运']) expect(carrierIdFromName(name), name).toBe('ylt-global-cargo');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('ylt-global-cargo');
  });

  it('asks the lookup as its track query does, and reads "订单不存在" as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(LOOKUP);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"orderCodes":["${UNKNOWN}"]}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { Origin: 'https://web.gosun2.com', Referer: 'https://web.gosun2.com/' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the tracks of the entry for the number newest first as wall clocks, staged by the delivery wording and the shared rules', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(found([entry({ orderCode: 'OTHER123', tracks: [] }), entry()])));
    const result = await new YltTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: '货物已派送并签收', last_update: null,
      last_update_local: '2026-11-24T14:05:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.time])).toEqual([
      ['2026-11-24T14:05:00', '货物已派送并签收', undefined],
      ['2026-11-10T22:40:00', 'Departed Guangzhou airport', undefined],
      ['2026-11-02T10:15:00', 'Received at Guangzhou warehouse', undefined],
    ]);
  });

  it('reads an order held without tracks as having no history', () => {
    expect(() => parseYltReply(found([entry({ tracks: [] })]), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another reason, another number, a malformed reply or a block page as not found', () => {
    const read = (body: string) => () => parseYltReply(body, UNKNOWN);
    expect(read(found([entry({ result: false, msg: '系统繁忙' })]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(found([entry({ orderCode: 'OTHER123' })]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(found([]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":500,"msg":"系统异常"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":200}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([entry({ result: null })]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([entry({ tracks: [track('2026-02-30 10:00', 'x', 1)] })]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new YltTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Bad Gateway</html>', { status: 502 }));
    await expect(new YltTracker({ fetcher: gone }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'AB1', 'ABCDEFGHIJ', `${UNKNOWN}/1`, '1'.repeat(41), `${UNKNOWN},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeYltNumber('ylt 1234 5678')).toBe('YLT12345678');
  });
});
