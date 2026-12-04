import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { aafLookupUrl, AafTracker, adapter } from './adapter.js';
import { normalizeAafNumber, parseAaf } from './parser.js';
import { aafCode, statusMap } from './status.js';

// Made-up numbers: the synthetic order, and one the lookup answers as unknown.
const NUMBER = 'AAGM2612000017';
const UNKNOWN = 'AAGM2612000025';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Reply { code: unknown; message: unknown; data: Row[] }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (rows: Row[]) => void) => { const reply = fixture('found'); change(reply.data); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });

describe('AAF numbers', () => {
  it('takes the company’s names', () => {
    for (const name of ['AAF', '深圳市美通供应链有限公司', '美通供应链']) expect(carrierIdFromName(name), name).toBe('aaf');
  });

  it('claims no shape', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('aaf');
  });
});

describe('AAF tracking lookup', () => {
  it('asks the site’s lookup for the whole number, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new AafTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' aagm-2612 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(aafLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe('https://www.szaaf.com/v1/track/aafOrderTrack/getTrackInfo');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ orderNo: NUMBER, custVisible: '1' });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(headers).not.toContain('authorization');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'aaf', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows that happened on their wall clocks, newest first, staged by the tracker’s templates', () => {
    const result = parseAaf(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '您的订单已于2026-09-25 18:30:54签收/派送完成。', last_update: null, last_update_local: '2026-09-25T18:30:54',
      expected_delivery: null });
    expect(result.events!.map(({ local_time: local, location, stage }) => [local, location, stage])).toEqual([
      ['2026-09-25T18:30:54', 'US', 'delivered'],
      ['2026-09-24T16:23:29', 'LAX', 'in_transit'],
      ['2026-09-23T06:14:21', undefined, 'in_transit'],
      ['2026-09-22T13:11:18', 'SZX', 'in_transit'],
      ['2026-09-19T18:02:31', undefined, 'accepted'],
      ['2026-09-18T11:44:54', undefined, 'accepted'],
      ['2026-09-18T10:12:51', undefined, 'registered'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time && !event.provider_code && event.stage_source === 'carrier_map')).toBe(true);
    // The expected step is no scan, and the tracker's stand-in for a place in China is no place.
    expect(JSON.stringify(result)).not.toMatch(/预计2026-09-30派送|国内地点|synthetic/);
    const reversed = parseAaf(changed((rows) => { rows.reverse(); }), NUMBER);
    expect(reversed.events![0]).toMatchObject({ local_time: '2026-09-25T18:30:54' });
    // A newer row without a stage leaves the delivery undecided; one the shared rules read stages itself.
    const later = (content: string) => changed((rows) => { rows.unshift({ ...rows[1]!, content, eventTime: '2026-09-26 09:00:00' }); });
    const unread = parseAaf(later('订单备注已更新'), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '订单备注已更新' });
    expect(unread).not.toHaveProperty('current_stage');
    expect(unread.events![0]).not.toHaveProperty('stage');
    const worded = parseAaf(later('包裹已到达海外仓'), NUMBER);
    expect(worded.events![0]).toMatchObject({ stage: 'in_transit', stage_source: expect.stringMatching(/^wording:/) });
  });

  it('reads only rows of the whole number asked', () => {
    // Asked by a customer's own reference, the lookup answers the system order's rows.
    expect(() => parseAaf(fixture('found'), 'REF2612000017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAaf(changed((rows) => { rows[3]!.orderNo = 'AAGM2612000033'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseAaf(changed((rows) => { for (const row of rows) row.orderNo = 'aagm 2612 000017'; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads only the lookup’s own unknown answer as not found, anything else as a failure', async () => {
    expect(() => parseAaf(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAaf({ success: false, code: 500, message: '系统异常' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAaf({ success: false, code: 401, message: '系统无此订单号对应的订单信息' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAaf(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAaf({ code: 200, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAaf({ code: 200, data: [] }, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAaf(changed((rows) => { rows.splice(1); }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAaf(changed((rows) => { rows[1]!.eventTime = '2026-09-31 18:30:54'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAaf(changed((rows) => { rows[1]!.content = {}; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new AafTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(raw('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>安全验证</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>安全验证</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new AafTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new AafTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeAafNumber('aagm-2612-000017')).toBe(NUMBER);
    for (const number of ['1', 'AAGM', 'AAG12', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeAafNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new AafTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'aaf', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('maps the tracker’s templates whatever clocks fill them, and nothing else', () => {
    expect(aafCode('您的订单已于2026-01-02 03:04:05起飞。')).toBe('起飞');
    expect(aafCode('您的订单已于2026-01-02 03:04:05落地')).toBe('落地');
    expect(aafCode('预配航班：预计2026-01-02起飞，预计2026-01-03落地')).toBe('预配航班');
    expect(aafCode('您的订单已于昨天起飞。')).toBeUndefined();
    expect(aafCode('已下单，待付款')).toBeUndefined();
    expect(statusMap.stage(null, '您的订单已于2026-01-02 03:04:05签收/派送完成。')).toBe('delivered');
    expect(statusMap.stage('已经入仓', '')).toBe('accepted');
    expect(statusMap.stage(null, '派送中')).toBeUndefined();
  });
});
