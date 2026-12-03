import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JetGlobalTracker, normalizeJetGlobalNumber, parseJetGlobalReply } from './adapter.js';

// A made-up number, and the tracker's answer for a number it does not hold, as it gave it.
const UNKNOWN = 'JET2000000000001';
const NOT_FOUND = '{"code":1,"data":"","msg":"查询数据为空"}';
const row = (create_time: string, order_state: number, statusDesc: string) => ({ create_time, order_state, statusDesc });
// A synthetic found reply in the shape the tracking page's script reads: rows grouped by day, as lists or keyed objects.
const order = (extra: Record<string, unknown> = {}) => ({ order_info_id: 1, ref_no: UNKNOWN, progressStatus: { 104: 1 },
  delivery_times: '', delivery_days: '', sf_no: null, deliveryStatus: {
    '2026-11-20': [row('09:05:00', 102, '派送中'), row('15:40:12', 104, '<span>已完成派送</span>')],
    '2026-11-19': { 0: row('18:30', 50, '開始派送') },
  }, ...extra });
const answer = (...orders: unknown[]) => JSON.stringify({ code: 0, data: orders, msg: 'ok' });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('JET Global', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Jet Global Logistics', '捷通物流']) expect(carrierIdFromName(name), name).toBe('jet-global');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('jet-global');
  });

  it('posts the number as the tracking page does, accepting JSON, and reads the empty result as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.jetft.com/getTacking');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Accept: 'application/json, text/plain, */*' } });
    expect([...(init.body as FormData).entries()]).toEqual([['orderArr[]', UNKNOWN], ['type', 'cn']]);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first on their wall clocks, staging the states the page names by its codes', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(answer(order())));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description])).toEqual([
      ['2026-11-20T15:40:12', '104', '已完成派送'],
      ['2026-11-20T09:05:00', '102', '派送中'],
      ['2026-11-19T18:30:00', '50', '開始派送'],
    ]);
    expect(result.events![0]).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-11-20T15:40:12' });
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('names SF Express as the delivering carrier once the order has an SF number, and reads a delivery exception', () => {
    const result = parseJetGlobalReply(answer(order({ sf_no: 'SF1234567890123',
      deliveryStatus: { '2026-11-21': [row('2026-11-21 10:00:00', 105, '派送異常')] } })), UNKNOWN);
    expect(result).toMatchObject({ delivery_carrier: 'sf-express', delivery_tracking_number: 'SF1234567890123', current_stage: 'exception' });
  });

  it('picks the order named by the number and refuses orders that are not one parcel', () => {
    const other = order({ ref_no: 'JET2000000000002' });
    expect(parseJetGlobalReply(answer(other, order()), UNKNOWN).events).toHaveLength(3);
    expect(() => parseJetGlobalReply(answer(other, order({ ref_no: 'JET2000000000003' })), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('never reads a refusal, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseJetGlobalReply(body, UNKNOWN);
    expect(read('{"code":1,"data":"","msg":"系统繁忙"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":0,"data":"","msg":"ok"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(order({ deliveryStatus: { 'not a day': [row('09:00', 50, 'x')] } })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(order({ deliveryStatus: { '2026-02-30': [row('09:00', 50, 'x')] } })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer(order({ deliveryStatus: {} })))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>An error occurred.</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>An error occurred.</html>', { status: 500 }));
    await expect(new JetGlobalTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['JET', `${UNKNOWN},${UNKNOWN}`, 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeJetGlobalNumber('jet 2000000000001')).toBe(UNKNOWN);
  });
});
