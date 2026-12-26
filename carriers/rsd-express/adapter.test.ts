import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { INTELINK_RELEASE_UNDONE } from '../chiao-international/status.js';
import { adapter, TENANT } from './adapter.js';
import { BOOKED_FLIGHT, HOLIDAY, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Made-up numbers: the synthetic order's tracking and reference numbers, and one the platform answers as unknown.
const NUMBER = 'RSD2612000017';
const REFERENCE = 'REF2612000033';
const UNKNOWN = 'TEST0000000001';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });
const track = (body: string, number: string, init?: ResponseInit) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(body, init));
  return { fetcher, result: adapter({ fetcher, recorder: NOOP_RECORDER } as never).track({ number }, { budgetMs: 5000 }) };
};

describe('RSD numbers', () => {
  it('takes the company’s names and claims no shape', () => {
    for (const name of ['RSD', '锐速达国际物流', '上海锐速达国际物流有限公司', 'VMN EXPRESS', '维马纳国际物流']) expect(carrierIdFromName(name), name).toBe('rsd-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('rsd-express');
  });
});

describe('RSD tracking lookup', () => {
  it('posts the whole number to the platform’s own host under RSD’s company, as its tracking page does', async () => {
    const { fetcher, result } = track(raw('found'), ' rsd 2612000017 ');
    await expect(result).resolves.toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_update: '2026-10-03T08:45:00Z', destination_country: 'US' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://rsdexp.intelink.net.cn/ord/order/guest/pod');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ company: 10226, language: 'zh-CN', trackNoList: [NUMBER] });
    expect(TENANT).toMatchObject({ carrier: 'rsd-express', provider: 'RSD' });
    await expect(track(raw('found'), REFERENCE).result).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(track(raw('found'), UNKNOWN).result).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('reads only the platform’s bare no-order answer as not found, anything else as a failure', async () => {
    await expect(track(raw('not-found'), UNKNOWN).result).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track('{"code":"0","data":[{"trackNo":"TEST0000000001","msg":"系统繁忙"}]}', UNKNOWN).result).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track('<html><title>安全验证</title></html>', UNKNOWN).result).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track('', UNKNOWN, { status: 429 }).result).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(adapter({ fetcher: vi.fn(), recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'rsd-express', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup, and stages each code of the company’s list but the withdrawn release', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, ''), entry.code).toBe(entry.stage ?? undefined);
    expect(statusMap.stage(INTELINK_RELEASE_UNDONE.code, '')).toBeUndefined();
    expect(statusMap.stage(HOLIDAY.code, '')).toBeUndefined();
    expect(statusMap.gaps).toEqual([INTELINK_RELEASE_UNDONE, HOLIDAY, BOOKED_FLIGHT]);
    // The flight expected is a forecast, whatever its row says.
    expect(statusMapAnswer({ carrier: 'rsd-express', providerCode: 'YJHB', description: '预计航班 12.18' })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });
});
