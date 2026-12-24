import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, normalizeTianshengNumber, parseTianshengReply, TianshengTracker } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":200,"message":"操作成功","data":[{"id":null,"routeList":null,"wayBillNo":null,"consumerOrderId":null,"postCode":null,"countryName":null,"wayBillTransferNumber":null,"wayStatus":null,"wayStatusShow":null,"currentNo":"TEST0000000001","virtualServiceTypeId":null}],"requestDate":1796334122408}';
// Synthetic replies in the shape the tracking page reads: the waybill's entry and its rows.
const route = (routeTime: string | null, routeContent: string) => ({ routeTime, routeContent });
const entry = (fields: Record<string, unknown> = {}) => ({ id: 7, wayBillNo: 'TS2611020001', consumerOrderId: 'FBA-REF-1', postCode: '91761',
  countryName: 'United States', wayBillTransferNumber: '1Z999AA10123456784', wayStatus: 3, wayStatusShow: 'Delivered', currentNo: UNKNOWN,
  virtualServiceTypeId: null, routeList: [
    route('2026-11-02 10:15:00', 'Received at Guangzhou warehouse'),
    route('2026-11-24 14:05', 'Delivered'),
    route('2026-11-10 22:40:00', 'Departed from origin airport'),
    route(null, 'Awaiting'),
  ], ...fields });
const found = (entries: unknown[]) => JSON.stringify({ code: 200, message: '操作成功', data: entries, requestDate: 1796334122408 });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tiansheng Cross-border', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Tiansheng Cross-border', '天盛跨境', '天盛跨境供应链']) expect(carrierIdFromName(name), name).toBe('tiansheng-cross-border');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('tiansheng-cross-border');
  });

  it('asks the lookup as its tracking page does over plain HTTP, and reads an empty entry as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(LOOKUP);
    expect(LOOKUP).toBe('http://track.tiansheng.vip/prod-api/bill/wayBill/traceOrderNodeInfo');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `["${UNKNOWN}"]`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json', Referer: 'http://track.tiansheng.vip/' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the entry for the number newest first as wall clocks, its status label, its destination and its forwarding number, without its references', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(found([entry({ currentNo: 'OTHER123', routeList: [] }), entry()])));
    const result = await new TianshengTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-11-24T14:05:00', expected_delivery: null, destination_country: 'US', delivery_tracking_number: '1Z999AA10123456784' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-11-24T14:05:00', 'Delivered', 'delivered'],
      ['2026-11-10T22:40:00', 'Departed from origin airport', 'in_transit'],
      ['2026-11-02T10:15:00', 'Received at Guangzhou warehouse', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/91761|FBA-REF-1|TS2611020001/);
    // Its own numbers are no other carrier's, and a value in another form is left.
    for (const wayBillTransferNumber of [UNKNOWN, 'TS2611020001', '', null, {}, 'see invoice']) {
      expect(parseTianshengReply(found([entry({ wayBillTransferNumber })]), UNKNOWN)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('keeps a waybill listed with its status alone, and one with neither rows nor status as without a history', () => {
    expect(parseTianshengReply(found([entry({ routeList: [], wayStatusShow: 'In transit', countryName: '美国' })]), UNKNOWN))
      .toMatchObject({ status: 'in_transit', last_status_text: 'In transit', summary_only: true, events: [] });
    expect(() => parseTianshengReply(found([entry({ routeList: null, wayStatusShow: null })]), UNKNOWN))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another code, another number, a malformed reply or a block page as not found', () => {
    const read = (body: string) => () => parseTianshengReply(body, UNKNOWN);
    expect(read('{"code":500,"message":"系统出错"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(found([entry({ currentNo: 'OTHER123' })]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(found([]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":200}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([entry({ wayBillNo: null })]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(found([entry({ routeList: [route('2026-02-30 10:00', 'x')] })]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new TianshengTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Bad Gateway</html>', { status: 502 }));
    await expect(new TianshengTracker({ fetcher: gone }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'AB1', 'ABCDEFGHIJ', `${UNKNOWN}/1`, '1'.repeat(41), `${UNKNOWN},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTianshengNumber('ts 1234 5678')).toBe('TS12345678');
  });
});
