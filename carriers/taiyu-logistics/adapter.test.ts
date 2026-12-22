import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TAIYU_LOGISTICS_API, TaiyuLogisticsTracker, taiyuLogisticsForm } from './adapter.js';
import { normalizeTaiyuLogisticsNumber, parseTaiyuLogistics } from './parser.js';
import { TAIYU_LOGISTICS_MAP, taiyuLogisticsStage } from './status.js';

// Made-up numbers: the synthetic parcel, and one the tracker answers as unknown.
const NUMBER = 'TY9900000017';
const UNKNOWN = 'TY9900000025';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
interface Reply { code: unknown; msg: unknown; data: { date_time: unknown; description: unknown }[] }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('found'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('Taiyu Logistics numbers', () => {
  it('takes the company’s names', () => {
    for (const name of ['Taiyu Logistics', 'TYL', '泰裕物流', '广州泰裕物流有限公司', 'Guangzhou Maxwell Logistics']) {
      expect(carrierIdFromName(name), name).toBe('taiyu-logistics');
    }
  });

  it('claims no shape, and reads the number out of a link to its tracking page', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('taiyu-logistics');
    for (const link of [`http://www.ty-logis.com/en/wl-search?keys=${NUMBER}`, `http://www.ty-logis.com/物流查询?keys=${NUMBER}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'taiyu-logistics' });
    }
  });
});

describe('Taiyu Logistics tracking lookup', () => {
  it('posts the page’s form for the whole number over plain HTTP, without a session or a referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new TaiyuLogisticsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ty-9900 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(TAIYU_LOGISTICS_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ order_num: NUMBER });
    expect(String(init!.body)).toBe(taiyuLogisticsForm(NUMBER).toString());
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('referer');
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'taiyu-logistics', step: 'direct', outcome: 'ok' }));
  });

  it('reads the page’s layout on the scans’ wall clocks, staged by the shared wording rules', () => {
    const result = parseTaiyuLogistics(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-06-18T14:36:00', expected_delivery: null });
    expect(result.events!.map(({ local_time: local, description, stage }) => [local, description, stage])).toEqual([
      ['2026-06-18T14:36:00', 'Delivered', 'delivered'],
      ['2026-06-18T08:12:00', 'Out for delivery', 'out_for_delivery'],
      ['2026-06-16T21:05:00', 'Customs clearance completed', 'in_transit'],
      ['2026-06-15T10:40:00', 'Arrived at destination airport', 'in_transit'],
      ['2026-06-13T23:50:00', '航班已起飞', 'in_transit'],
      ['2026-06-12T16:20:00', 'Shipment received at warehouse', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
  });

  it('orders the scans newest first, keeps an instant a scan’s offset states, and reads any code but 1', () => {
    expect(parseTaiyuLogistics(changed((r) => { r.data.reverse(); }), NUMBER).events![0]).toMatchObject({ description: 'Delivered' });
    const offset = parseTaiyuLogistics(changed((r) => { r.data = [{ date_time: '2026-06-18T14:36:00+02:00', description: 'Delivered' }]; }), NUMBER);
    expect(offset).toMatchObject({ last_update: '2026-06-18T14:36:00+02:00', current_stage: 'delivered' });
    expect(offset.events![0]).not.toHaveProperty('local_time');
    expect(parseTaiyuLogistics(changed((r) => { r.code = 200; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
    expect(parseTaiyuLogistics(changed((r) => { r.data[0]!.date_time = '2026-06-18 14:36'; }), NUMBER))
      .toMatchObject({ last_update_local: '2026-06-18T14:36:00' });
    const unread = parseTaiyuLogistics(changed((r) => { r.data = [r.data[4]!]; r.data[0]!.description = '货物已装箱'; }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '货物已装箱' });
    expect(unread).not.toHaveProperty('current_stage');
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseTaiyuLogistics(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTaiyuLogistics({ code: 1, data: [], msg: 'Too many requests' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTaiyuLogistics({ code: 1, msg: 'No query information available' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTaiyuLogistics(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTaiyuLogistics({ code: '0', data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTaiyuLogistics({ code: 0, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTaiyuLogistics(changed((r) => { r.data = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTaiyuLogistics(changed((r) => { r.data[0]!.date_time = '2026-06-31 14:36:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTaiyuLogistics(changed((r) => { r.data[0]!.description = 42; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new TaiyuLogisticsTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(raw('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>安全验证</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the tracker', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new TaiyuLogisticsTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new TaiyuLogisticsTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeTaiyuLogisticsNumber('ty-9900-0000-17')).toBe(NUMBER);
    for (const number of ['TY99', 'TAIYUTYL', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeTaiyuLogisticsNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new TaiyuLogisticsTracker({ fetcher }).fetch('XW')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'taiyu-logistics', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('holds no wording of its own', () => {
    expect(TAIYU_LOGISTICS_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(TAIYU_LOGISTICS_MAP.gaps).toEqual([]);
    expect(taiyuLogisticsStage('Delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
  });
});
