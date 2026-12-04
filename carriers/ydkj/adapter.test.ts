import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YDKJ_API, YdkjTracker, ydkjForm } from './adapter.js';
import { normalizeYdkjNumber, parseYdkj } from './parser.js';
import { YDKJ_MAP, ydkjStage } from './status.js';

// Made-up numbers: the synthetic box, and one the lookup answers as unknown.
const NUMBER = 'YD99000017U001';
const UNKNOWN = 'YD99000025U001';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
interface Box { status: unknown; parcel_number: unknown; tracking_number: unknown; traces: { info: unknown; time: unknown }[] }
interface Reply { code: unknown; msg: { data: Box } }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (box: Box, reply: Reply) => void) => { const reply = fixture('found'); change(reply.msg.data, reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });

describe('YDKJ numbers', () => {
  it('takes the company’s names', () => {
    for (const name of ['YDKJ', '易达跨境', '易达（深圳）跨境供应链管理有限公司', 'Yida Cross-Border Supply Chain']) {
      expect(carrierIdFromName(name), name).toBe('ydkj');
    }
  });

  it('claims no shape', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ydkj');
  });
});

describe('YDKJ tracking lookup', () => {
  it('posts the home page’s form for the whole number over plain HTTP, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YdkjTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' yd-9900 0017u001 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(YDKJ_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ order: NUMBER });
    expect(String(init!.body)).toBe(ydkjForm(NUMBER).toString());
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ydkj', step: 'direct', outcome: 'ok' }));
  });

  it('reads the box’s rows on their wall clocks, newest first, staged by its status and the shared wording rules', () => {
    const result = parseYdkj(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-06-18T14:36:00', expected_delivery: null });
    expect(result.events!.map(({ local_time: local, description, stage }) => [local, description, stage])).toEqual([
      ['2026-06-18T14:36:00', 'Delivered', 'delivered'],
      ['2026-06-18T08:12:00', 'Out for delivery', 'out_for_delivery'],
      ['2026-06-16T21:05:00', 'Customs clearance completed', 'in_transit'],
      ['2026-06-13T23:50:00', '航班已起飞', ydkjStage('航班已起飞')?.stage],
      ['2026-06-12T16:20:00', '深圳仓 已入库', ydkjStage('深圳仓 已入库')?.stage],
      ['2026-06-12T10:02:31', '订单已创建', ydkjStage('订单已创建')?.stage],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
  });

  it('orders rows newest first, falls back to the newest staged row, and reads a box by its delivery number too', () => {
    expect(parseYdkj(changed((box) => { box.traces.reverse(); }), NUMBER).events![0]).toMatchObject({ description: 'Delivered' });
    const unstated = parseYdkj(changed((box) => { box.status = ''; }), NUMBER);
    expect(unstated).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    const unread = parseYdkj(changed((box) => { box.status = null; box.traces = [{ info: '货物已装箱', time: '2026-06-12 16:20' }]; }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '货物已装箱', last_update_local: '2026-06-12T16:20:00' });
    expect(unread).not.toHaveProperty('current_stage');
    const delivery = changed((box) => { box.parcel_number = 'YD99000033U001'; box.tracking_number = UNKNOWN; });
    expect(parseYdkj(delivery, UNKNOWN)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads only a box that is the whole number asked, never a part match', () => {
    // The lookup answers part of a number with a box holding it.
    expect(() => parseYdkj(fixture('found'), 'YD99000017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYdkj(changed((box) => { box.parcel_number = 'YD99000017U002'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseYdkj(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The answer must name the number asked.
    expect(() => parseYdkj(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYdkj({ code: 0, msg: { msg: '请输入号码' }, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYdkj({ code: 0, msg: { data: '系统繁忙' } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYdkj(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYdkj({ code: '1', msg: {} }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYdkj(changed((_box, reply) => { (reply.msg as { data: unknown }).data = 'x'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYdkj(changed((box) => { box.traces = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseYdkj(changed((box) => { box.traces[0]!.time = '2026-06-31 14:36:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseYdkj(changed((box) => { box.traces[0]!.info = 42; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new YdkjTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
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
    await expect(new YdkjTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new YdkjTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeYdkjNumber('yd-9900-0017-u001')).toBe(NUMBER);
    for (const number of ['YD99', 'YDKJYDKJ', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeYdkjNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YdkjTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'ydkj', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('holds no wording of its own', () => {
    expect(YDKJ_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(YDKJ_MAP.gaps).toEqual([]);
    expect(ydkjStage('Delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
  });
});
