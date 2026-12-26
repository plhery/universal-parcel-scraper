import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TENGXIN_API, TengxinTracker, tengxinBody } from './adapter.js';
import { normalizeTengxinNumber, parseTengxin } from './parser.js';
import { statusMap } from './status.js';

// Made-up numbers: the synthetic order, its transfer number, and one the lookup answers as unknown.
const NUMBER = 'TXFB2612000017';
const TRANSFER = '9900000000000017001';
const UNKNOWN = 'TXFB2612000025';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Order { billNo: unknown; trackList: Row[] }
interface Reply { code: unknown; message: unknown; data: Order[]; total: unknown }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (order: Order, reply: Reply) => void) => { const reply = fixture('found'); change(reply.data[0]!, reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('TENGXIN numbers', () => {
  it('takes the company’s names', () => {
    for (const name of ['TENGXIN', '腾信物流', '浙江腾信国际物流', 'TX FBA']) expect(carrierIdFromName(name), name).toBe('tengxin');
  });

  it('claims no shape', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('tengxin');
  });
});

describe('TENGXIN tracking lookup', () => {
  it('posts the tracking page’s request for the whole number, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new TengxinTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' txfb-2612 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(TENGXIN_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/json', ownersystem: 'EMPLOYEE_TERMINAL', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ billNoList: [NUMBER] });
    expect(String(init!.body)).toBe(tengxinBody(NUMBER));
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(headers).not.toContain('authorization');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'tengxin', step: 'direct', outcome: 'ok' }));
  });

  it('reads the order’s rows on their wall clocks, newest first, staged by their labels', () => {
    const result = parseTengxin(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Goods delivered to the warehouse, POD uploaded to the system and available for download',
      last_update: null, last_update_local: '2026-08-21T16:40:00', expected_delivery: null });
    expect(result.events!.map(({ local_time: local, provider_code: code, stage }) => [local, code, stage])).toEqual([
      ['2026-08-21T16:40:00', '上传POD', 'delivered'],
      ['2026-08-18T10:05:00', '已实际预约送FBA仓', 'out_for_delivery'],
      ['2026-08-15T09:30:00', '提柜(货)', 'in_transit'],
      ['2026-08-14T22:10:00', '清关放行（海运）', 'in_transit'],
      ['2026-08-13T07:45:00', '卸船', 'in_transit'],
      ['2026-08-12T18:00:00', '抵港', 'in_transit'],
      ['2026-07-20T03:00:00', '实际离港', 'in_transit'],
      ['2026-07-19T21:15:00', '装船', 'in_transit'],
      ['2026-07-16T14:20:00', '进场', 'in_transit'],
      ['2026-07-14T11:02:00', '仓库收货', 'accepted'],
      ['2026-07-13T09:12:31', '提交预报', 'registered'],
    ]);
    expect(result.events![0]).toMatchObject({ location: '美国-纽约(ABE8 Robbinsville,NJ)', stage_source: 'carrier_map' });
    expect(result.events![10]).not.toHaveProperty('location');
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
  });

  it('reads the destination country and the transfer number the last courier delivers under', () => {
    expect(parseTengxin(fixture('found'), NUMBER)).toMatchObject({ destination_country: 'US', delivery_tracking_number: TRANSFER });
    for (const fields of [{ billTrackNo: null, recipientCountry: null }, { billTrackNo: NUMBER, recipientCountry: '-' }]) {
      const result = parseTengxin(changed((order) => { Object.assign(order.trackList[0]!, fields); }), NUMBER);
      expect(result).not.toHaveProperty('destination_country');
      expect(result).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('falls back to the Chinese wording, the shared wording rules and the order’s status', () => {
    const chinese = parseTengxin(changed((order) => { order.trackList.forEach((row) => { row.trackInfoEn = ''; }); }), NUMBER);
    expect(chinese.last_status_text).toBe('货物已送仓，POD已上传系统，可自行下载查看');
    const reversed = parseTengxin(changed((order) => { order.trackList.reverse(); }), NUMBER);
    expect(reversed.events![0]).toMatchObject({ provider_code: '上传POD' });
    const worded = parseTengxin(changed((order) => {
      order.trackList = [{ ...order.trackList[0]!, trackName: '派送', trackInfo: '已签收', trackInfoEn: 'Delivered' }];
    }), NUMBER);
    expect(worded).toMatchObject({ current_stage: 'delivered' });
    expect(worded.current_stage_source).not.toBe('carrier_map');
    const unread = parseTengxin(changed((order) => {
      order.trackList = [{ ...order.trackList[0]!, trackName: '备注', trackInfo: '请联系客服', trackInfoEn: 'Please contact us' }];
    }), NUMBER);
    expect(unread).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Please contact us' });
    const blank = parseTengxin(changed((order) => {
      order.trackList = [{ ...order.trackList[0]!, trackName: null, status: null, trackInfo: '请联系客服', trackInfoEn: 'Please contact us' }];
    }), NUMBER);
    expect(blank).toMatchObject({ status: 'unknown' });
    expect(blank).not.toHaveProperty('current_stage');
  });

  it('reads an order by its transfer number too, and only an order that is the whole number asked', () => {
    expect(parseTengxin(fixture('found'), TRANSFER)).toMatchObject({ current_stage: 'delivered' });
    // The lookup matches other fields of other customers' orders.
    expect(() => parseTengxin(fixture('found'), 'TXFB2612')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTengxin(fixture('found'), 'REF0017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const twice = changed((order, reply) => { reply.data.push(JSON.parse(JSON.stringify({ ...order, billNo: 'TXFB2612000033' }))); });
    expect(() => parseTengxin(twice, TRANSFER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseTengxin(twice, NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads an empty answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseTengxin(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTengxin({ code: 500, message: '请求参数不能为空', data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTengxin({ code: 401, message: '没有认证' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTengxin(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTengxin({ code: 200, data: {} }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTengxin({ code: 200, data: ['x'] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTengxin(changed((order) => { order.trackList = []; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTengxin(changed((order) => { order.trackList.forEach((row) => { row.trackInfo = ''; row.trackInfoEn = ''; }); }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTengxin(changed((order) => { order.trackList[0]!.trackTime = '2026-06-31 14:36:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTengxin(changed((order) => { order.trackList[0]!.trackInfo = 42; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new TengxinTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('{"status":404,"error":"Not Found"}', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>安全验证</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>安全验证</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new TengxinTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new TengxinTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeTengxinNumber('txfb-2612-000017')).toBe(NUMBER);
    for (const number of ['1', 'TX99', 'TXFBTXFB', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeTengxinNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new TengxinTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'tengxin', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('maps the tracker’s labels and the order status', () => {
    expect(statusMap.stage('上传POD', '上传POD')).toBe('delivered');
    expect(statusMap.stage('已清关', '已清关')).toBe('in_transit');
    expect(statusMap.stage('派送', '派送')).toBeUndefined();
    // The vessel's expected days are forecasts: they keep the stage before them.
    for (const providerCode of ['预计离港', '预计到港']) expect(statusMapAnswer({ carrier: 'tengxin', providerCode, description: `${providerCode} 12.18` })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    expect(statusMap.stage(null, '上传POD')).toBeUndefined();
  });
});
