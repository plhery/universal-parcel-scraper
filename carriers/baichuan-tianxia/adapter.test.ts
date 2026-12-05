import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, BCTX_API, bctxBody, BctxTracker } from './adapter.js';
import { normalizeBctxNumber, parseBctx } from './parser.js';
import { BCTX_MAP } from './status.js';

// Made-up numbers: the synthetic order's three numbers, and one the lookup answers as unknown.
const NUMBER = 'BCTX2612000017';
const WAYBILL = '1Z999AA10000000017';
const REFERENCE = 'REF2612000017';
const UNKNOWN = 'TEST0000000001';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Reply { code: unknown; msg?: unknown; data: { order_track: (Row & { logistics_list: Row[] })[] } }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('found'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, ...init });

describe('BCTX numbers', () => {
  it('takes the company’s names and claims no shape', () => {
    for (const name of ['BCTX', 'Baichuan Tianxia', '百川天下', '广州百川天下国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('baichuan-tianxia');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('baichuan-tianxia');
  });
});

describe('BCTX tracking lookup', () => {
  it('posts the whole number to the page’s lookup as its form does, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new BctxTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' bctx-2612 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(BCTX_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: bctxBody(NUMBER),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
    expect(bctxBody(NUMBER)).toBe(`number=${NUMBER}`);
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'baichuan-tianxia', step: 'direct', outcome: 'ok' }));
  });

  it('reads the order’s rows on their wall clocks, newest first, staged by the shared wording rules', () => {
    const result = parseBctx(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-10-06T16:45:00', expected_delivery: null });
    expect(result.events!.map(({ local_time: local, description }) => [local, description])).toEqual([
      ['2026-10-06T16:45:00', 'Delivered'],
      ['2026-10-02T09:10:00', '已提柜，安排派送'],
      ['2026-09-30T14:30:00', '船已到港'],
      ['2026-09-15T22:00:00', '开船'],
      ['2026-09-12T08:00:00', '货物已入仓'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location && !event.provider_code)).toBe(true);
    const day = parseBctx(changed((reply) => { reply.data.order_track[0]!.logistics_list[4]!.time = '2026/10/06'; }), NUMBER);
    expect(day).toMatchObject({ last_update_local: '2026-10-06' });
    const unread = parseBctx(changed((reply) => { reply.data.order_track[0]!.logistics_list.splice(4, 1); }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '已提柜，安排派送' });
    expect(unread).not.toHaveProperty('current_stage');
  });

  it('reads only the one order whose order, waybill or customer number is the whole number asked', () => {
    for (const number of [WAYBILL, REFERENCE]) expect(parseBctx(fixture('found'), number), number).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseBctx(fixture('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBctx(fixture('found'), 'BCTX261200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBctx(changed((reply) => { reply.data.order_track.push(reply.data.order_track[0]!); }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const other = changed((reply) => { reply.data.order_track.push({ ...reply.data.order_track[0]!, order_number: 'BCTX2612000025', waybill_number: '', user_order_number: '' }); });
    expect(parseBctx(other, NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads only the lookup’s no-order answer as not found, anything else as a failure', async () => {
    expect(() => parseBctx(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBctx({ code: 400, msg: '请输入单号' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBctx({ code: 500, msg: '系统异常' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBctx(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBctx({ code: 200, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBctx(changed((reply) => { reply.data.order_track[0]!.logistics_list = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBctx(changed((reply) => { reply.data.order_track[0]!.logistics_list[0]!.time = '2026-02-30 09:10:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBctx(changed((reply) => { reply.data.order_track[0]!.logistics_list[0]!.text = []; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new BctxTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>404</title></html>', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>安全验证</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new BctxTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new BctxTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeBctxNumber('bctx-2612-000017')).toBe(NUMBER);
    for (const number of ['1', 'BC', 'BC123', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeBctxNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new BctxTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'baichuan-tianxia', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup, and holds no wording of its own', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(BCTX_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(BCTX_MAP.gaps).toEqual([]);
  });
});
