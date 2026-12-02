import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, SKYJET_LOGISTICS_LOOKUP, SkyjetLogisticsTracker } from './adapter.js';
import { normalizeSkyjetLogisticsNumber, parseSkyjetLogistics } from './parser.js';
import { skyjetLogisticsStage, statusMap } from './status.js';

// The layout of Haixin Express's page on the same software, with invented numbers: no SkyJet Logistics number is public.
const NUMBER = 'HXYT9900000017';
const UNKNOWN = 'HXYT9900000025';
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
type Name = 'delivered' | 'not-found';
const page = (name: Name) => readFileSync(new URL(`../haixin-express/fixtures/${name}.html`, import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('SkyJet Logistics tracking lookup', () => {
  it('posts the tracking page\'s form for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new SkyjetLogisticsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' hxyt-9900 000017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(SKYJET_LOGISTICS_LOOKUP);
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ keyword: NUMBER, prid: '2', act: 'searchs' });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'skyjet-logistics', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows newest first on China\'s clock, with the destination the list item names', () => {
    const result = parseSkyjetLogistics(page('delivered'), NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收',
      last_update: '2026-04-18T11:05:00+08:00', last_update_local: '2026-04-18T11:05:00', delivered_at: '2026-04-18T11:05:00+08:00',
      expected_delivery: null, destination_country: 'ZA' });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-04-18T11:05:00', '已签收'],
      ['2026-04-14T09:30:00', '南非仓库已到货'],
      ['2026-04-03T18:12:09', '包裹出仓Package out warehouse'],
      ['2026-04-03T10:47:55', '包裹打包Parcel packing'],
      ['2026-04-02T15:20:41', '包裹申请打包Package application'],
    ]);
    expect(result.events![0]).toEqual({ time: '2026-04-18T11:05:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier',
      local_time: '2026-04-18T11:05:00', description: '已签收', stage: 'delivered', stage_source: expect.any(String) });
  });

  it('reads the not-found row for the number in the title as not found and anything else as a failure', async () => {
    expect(() => parseSkyjetLogistics(page('not-found'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The not-found row under another number's title, or the parcel of another number, is not this number's answer.
    expect(() => parseSkyjetLogistics(page('not-found'), 'HXYT9900000033', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSkyjetLogistics(page('delivered'), 'HXYT9900000033', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSkyjetLogistics('<html><body>维护中</body></html>', NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const rows = page('delivered').replace(/<tr class="logistics_floor_6tr0\d">[\s\S]*?<\/tr>/gu, '');
    expect(() => parseSkyjetLogistics(rows, NUMBER, READ_AT)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const lookup = (body: string, init?: ResponseInit) => new SkyjetLogisticsTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(page('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(page('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.skyjet.ltd/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, without a request, and is never offered by detection', async () => {
    for (const number of ['12345', 'HXYTABCDEF', `F${'1'.repeat(30)}`, 'HXYT99/0000', '']) {
      expect(() => normalizeSkyjetLogisticsNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new SkyjetLogisticsTracker({ fetcher }).fetch('HXYT1&act=x')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'skyjet-logistics', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('skyjet-logistics');
  });

  it('stages rows by the shared wording rules only', () => {
    expect(statusMap.stage(null, '已签收')).toBeUndefined();
    expect(skyjetLogisticsStage('已签收')).toMatchObject({ stage: 'delivered' });
    expect(skyjetLogisticsStage('新的状态')).toBeNull();
  });
});
