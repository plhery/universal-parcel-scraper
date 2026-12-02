import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, normalizeStCargoNumber, parseStCargoReply, StCargoTracker } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"msg":"\\u64cd\\u4f5c\\u6210\\u529f","code":0,"data":[]}';
const row = (operationTime: string, content: string) => ({ content, operationTime });
const answer = (data: unknown) => JSON.stringify({ msg: '操作成功', code: 0, data });
// A synthetic found reply in the shape the tracking page reads: rows with their text and wall clock.
const FOUND = answer([
  row('2026-11-27 16:00:00', '货物已到达广州仓库'),
  row('2026-12-02 09:30:00', 'Delivered'),
  row('2026-11-29 08:15', 'Departed from origin airport'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ST Cargo', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['ST Cargo', '广州世拓物流供应链有限公司', 'Stock Logistics Supply Chain']) expect(carrierIdFromName(name), name).toBe('st-cargo');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('st-cargo');
  });

  it('asks the lookup as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: '', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'http://www.stockcargo.cn/index.php?m=content&c=index&a=cargo_tracking&catid=20' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first as wall clocks, staged by their wording', () => {
    const result = parseStCargoReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-12-02T09:30:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.time])).toEqual([
      ['2026-12-02T09:30:00', 'Delivered', undefined],
      ['2026-11-29T08:15:00', 'Departed from origin airport', undefined],
      ['2026-11-27T16:00:00', '货物已到达广州仓库', undefined],
    ]);
  });

  it('drops repeated rows and reads a shipment whose rows carry no text as listed without a history', () => {
    const twice = [row('2026-11-27 16:00:00', 'Package information'), row('2026-11-27 16:00:00', 'Package information')];
    expect(parseStCargoReply(answer(twice), UNKNOWN).events).toHaveLength(1);
    expect(() => parseStCargoReply(answer([row('2026-11-27 16:00:00', ' ')]), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another code, a malformed reply or a block page as not found', () => {
    const read = (body: string) => () => parseStCargoReply(body, UNKNOWN);
    expect(read('{"msg":"error","code":1,"data":[]}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"msg":"ok","code":0}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"msg":"ok"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(['x']))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('2026-11-31 10:00:00', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([row('1764000000', 'x')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new StCargoTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new StCargoTracker({ fetcher: gone }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&a=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeStCargoNumber('st 123 456')).toBe('ST123456');
  });
});
