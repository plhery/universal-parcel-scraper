import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YunwujieTracker, yunwujieOrderUrl, yunwujieParcelUrl } from './adapter.js';
import { normalizeYunwujieNumber, parseYunwujieOrder, parseYunwujieParcel } from './parser.js';
import { statusMap } from './status.js';

// Made-up numbers: the synthetic order, and one both lookups answer as unknown.
const NUMBER = 'YWJ2612000017';
const UNKNOWN = 'YWJ2612000025';
type Name = 'found' | 'not-found' | 'parcel-found' | 'parcel-not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Reply { code: unknown; message: unknown; data: { orderNumber: unknown; track: Row[] }[] }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (rows: Row[], reply: Reply) => void) => { const reply = fixture('found'); change(reply.data[0]!.track, reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });
// Answers each lookup with its own fixture.
const routed = (order: string, parcel: string) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
  response(String(url).includes('/tracking/getTrackInfo') ? order : parcel));

describe('YUNWUJIE numbers', () => {
  it('takes the company’s names', () => {
    for (const name of ['YUNWUJIE', '运无界', '深圳市运无忧']) expect(carrierIdFromName(name), name).toBe('yunwujie');
  });

  it('claims no shape', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('yunwujie');
  });
});

describe('YUNWUJIE tracking lookups', () => {
  it('asks the freight lookup by order number, without a session', async () => {
    const fetcher = routed(raw('found'), raw('parcel-not-found'));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YunwujieTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ywj-2612 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(yunwujieOrderUrl(NUMBER));
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({ orderNumber: NUMBER, type: '1', status: '1' });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(headers).not.toContain('authtoken');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'yunwujie', step: 'direct', outcome: 'ok' }));
  });

  it('asks the small-parcel lookup after the freight lookup’s not-found, and is not found only after both', async () => {
    const parcel = routed(raw('not-found'), raw('parcel-found'));
    await expect(new YunwujieTracker({ fetcher: parcel }).fetch(UNKNOWN, { budgetMs: 5000 })).resolves.toMatchObject({
      current_stage: 'delivered', last_status_text: 'Delivered, front door', last_update_local: '2026-09-12T14:02:00' });
    expect(parcel).toHaveBeenCalledTimes(2);
    expect(String(parcel.mock.calls[1]![0])).toBe(yunwujieParcelUrl(UNKNOWN));
    const missing = routed(raw('not-found'), raw('parcel-not-found'));
    await expect(new YunwujieTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledTimes(2);
    // A failed freight lookup is never passed over.
    const failed = routed('{"code":50000,"message":"系统异常"}', raw('parcel-found'));
    await expect(new YunwujieTracker({ fetcher: failed }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(failed).toHaveBeenCalledOnce();
  });

  it('reads the order’s rows on their wall clocks, newest first, staged by their label or the shared wording rules', () => {
    const result = parseYunwujieOrder(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '[已签收]货物已送达FBA仓库，签收完成', last_update: null, last_update_local: '2026-09-08T15:20:00', expected_delivery: null });
    expect(result.events!.map(({ local_time: local }) => local)).toEqual(['2026-09-08T15:20:00', '2026-09-06T09:00:00',
      '2026-09-03T18:45:00', '2026-09-01T07:30:00', '2026-08-18T22:00:00', '2026-08-14T16:12:00', '2026-08-13T10:05:41']);
    expect(result.events![0]).toMatchObject({ provider_code: '已签收', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.slice(1).every((event) => !event.provider_code && event.stage_source !== 'carrier_map')).toBe(true);
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    const reversed = parseYunwujieOrder(changed((rows) => { rows.reverse(); }), NUMBER);
    expect(reversed.events![0]).toMatchObject({ provider_code: '已签收' });
    const claim = parseYunwujieOrder(changed((rows) => { rows[0]!.content = '【赔付结案】已完成赔付'; }), NUMBER);
    expect(claim).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
  });

  it('reads only the entry that is the whole number asked', () => {
    expect(() => parseYunwujieOrder(fixture('found'), 'YWJ2612000033')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const twice = changed((_rows, reply) => { reply.data.push(JSON.parse(JSON.stringify(reply.data[0]))); });
    expect(() => parseYunwujieOrder(twice, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads only the lookups’ own unknown answers as not found, anything else as a failure', async () => {
    expect(() => parseYunwujieOrder(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYunwujieParcel(JSON.parse(raw('parcel-not-found')), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYunwujieOrder({ code: 40000, message: '请输入订单号' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunwujieOrder({ code: 44001, msg: '登录已失效,请重新登录!' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunwujieParcel({ code: 44001, msg: '登录已失效,请重新登录!' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunwujieOrder(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYunwujieOrder({ code: 10000, data: {} }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYunwujieParcel({ code: 10000, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYunwujieOrder(changed((rows) => { rows.splice(0); }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseYunwujieOrder(changed((rows) => { rows[0]!.trackTime = '2026-06-31 14:36:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYunwujieOrder(changed((rows) => { rows[0]!.content = 42; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new YunwujieTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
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
    await expect(new YunwujieTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeYunwujieNumber('ywj-2612-000017')).toBe(NUMBER);
    for (const number of ['1', 'FBA', 'YW99', 'YWJYWJYWJ', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeYunwujieNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YunwujieTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'yunwujie', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookups', async () => {
    await expect(adapter({ fetcher: routed(raw('found'), raw('parcel-not-found')), recorder: NOOP_RECORDER } as never).recognize!(NUMBER))
      .resolves.toMatchObject({ known: true });
    await expect(adapter({ fetcher: routed(raw('not-found'), raw('parcel-not-found')), recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN))
      .resolves.toEqual({ known: false });
  });

  it('maps the labels the page reads', () => {
    expect(statusMap.stage('已签收', '已签收')).toBe('delivered');
    expect(statusMap.stage('赔付结案', '赔付结案')).toBe('exception');
    expect(statusMap.stage(null, '已签收')).toBeUndefined();
  });
});
