import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AKNIEN_API, aknienBody, AknienTracker } from './adapter.js';
import { normalizeAknienNumber, parseAknien } from './parser.js';
import { AKNIEN_MAP } from './status.js';

// Made-up numbers: the synthetic order, and one the lookup answers as unknown.
const NUMBER = 'AKN2612000017';
const UNKNOWN = 'AKN2612000025';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Reply { code: unknown; data: (Row & { sysOrderTrajectoryTrackList: Row[] })[] }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('found'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json' }, ...init });

describe('Aknien numbers', () => {
  it('takes the company’s names, claims no shape and reads the number out of a link to its tracking page', () => {
    for (const name of ['Aknien', '尼恩国际物流', '尼恩供应链', '尼恩供应链管理（上海）有限公司']) expect(carrierIdFromName(name), name).toBe('aknien');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('aknien');
    for (const link of [`http://www.aknien.cn/logisticTracking?code=${NUMBER}`, `http://www.aknien.cn/en/logisticTracking?code=${NUMBER}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: NUMBER, carrier: 'aknien' });
    }
  });
});

describe('Aknien tracking lookup', () => {
  it('posts the whole number to the page’s lookup over plain HTTP, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new AknienTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' akn-2612 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(AKNIEN_API);
    expect(new URL(String(url)).protocol).toBe('http:');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: aknienBody(NUMBER),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/json;charset=utf-8' } });
    expect(JSON.parse(aknienBody(NUMBER))).toEqual({ orderNoList: [NUMBER], source: 1 });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'aknien', step: 'direct', outcome: 'ok' }));
  });

  it('reads the order’s rows on their wall clocks, newest first, staged by the shared wording rules', () => {
    const result = parseAknien(fixture('found'), NUMBER);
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
    const day = parseAknien(changed((reply) => { reply.data[0]!.sysOrderTrajectoryTrackList[4]!.clientTrajectoryDate = '2026-10-06'; }), NUMBER);
    expect(day).toMatchObject({ last_update_local: '2026-10-06' });
    const unread = parseAknien(changed((reply) => { reply.data[0]!.sysOrderTrajectoryTrackList.splice(4, 1); }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '已提柜，安排派送' });
    expect(unread).not.toHaveProperty('current_stage');
  });

  it('reads only the one order whose rows are all of the whole number asked', () => {
    expect(() => parseAknien(fixture('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAknien(changed((reply) => { reply.data[0]!.sysOrderTrajectoryTrackList[2]!.orderNo = UNKNOWN; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAknien(changed((reply) => { reply.data[0]!.orderNo = UNKNOWN; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAknien(changed((reply) => { reply.data.push(reply.data[0]!); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseAknien(changed((reply) => { delete reply.data[0]!.orderNo; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads only the empty answer as not found, anything else as a failure', async () => {
    expect(() => parseAknien(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAknien({ code: 500, msg: '系统异常', data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAknien({ code: 200, success: false, data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAknien(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAknien({ code: 200, data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAknien(changed((reply) => { reply.data[0]!.sysOrderTrajectoryTrackList = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAknien(changed((reply) => { reply.data[0]!.sysOrderTrajectoryTrackList[0]!.clientTrajectoryDate = '2026-02-30 09:10:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseAknien(changed((reply) => { reply.data[0]!.sysOrderTrajectoryTrackList[0]!.clientTrajectory = []; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new AknienTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>404 Not Found</title></html>', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>安全验证</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new AknienTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new AknienTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeAknienNumber('akn-2612-000017')).toBe(NUMBER);
    for (const number of ['1', 'NE', 'AKN12', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeAknienNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new AknienTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'aknien', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup, and holds no wording of its own', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(AKNIEN_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(AKNIEN_MAP.gaps).toEqual([]);
  });
});
