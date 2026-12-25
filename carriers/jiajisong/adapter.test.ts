import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { kepponLookupUrl, parseKeppon } from '../huaxintai/keppon.js';
import { adapter, JIAJISONG } from './adapter.js';
import { jiajisongStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = 'JJS0000001';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
const page = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const parse = (html = page('delivered'), number = WAYBILL) => parseKeppon(html, number, JIAJISONG, READ_AT);

describe('Jiajisong Transport on Keppon\'s tracking page', () => {
  it('asks the platform\'s page under the firm\'s tenant id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'jiajisong', steps: ['direct', 'retry'], recordsSteps: true });
    expect(instance.recognize).toBeUndefined();
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://se.keppon.cn:8056/OnlineTrack.aspx?cid=6022&yid=${WAYBILL}`);
    expect(String(url)).toBe(kepponLookupUrl(JIAJISONG, WAYBILL));
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first, on China\'s clock, with who signed beside the rows', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: '2025-03-21T19:15:41+08:00', last_update_local: '2025-03-21T19:15:41', expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2025-03-21T19:15:41', undefined, '已签收', 'delivered'],
      ['2025-03-21T12:26:28', '淮安市', '运输中，快件正在送货途中', 'out_for_delivery'],
      ['2025-03-21T10:36:16', '淮安市', '运输中，快件已在淮安公司入库，等待安排配送', 'in_transit'],
      ['2025-03-21T08:57:02', '淮安市', '运输中，快件已到达淮安，车辆等待卸车', 'in_transit'],
      ['2025-03-20T19:14:00', '常州市', '运输中，快件在前往【淮安】途中', 'in_transit'],
      ['2025-03-20T16:03:25', '常州市', '运输中，快件已在常州公司入库，待中转', 'in_transit'],
      ['2025-03-20T14:14:01', '常州市', '快件已到达常州市分拨中心，等待卸车', 'in_transit'],
      ['2025-03-18T20:22:49', '贵阳市', '快件已在贵阳市分拨中心承接装车，发往下一站【常州】', 'in_transit'],
      ['2025-03-18T18:15:17', undefined, '已发出，准备发往下一站', 'in_transit'],
      ['2025-03-18T16:03:40', '贵阳', '已收入，等待装车', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.signed_by).toBe('某某');
    expect(viewerText(result)).not.toContain('某某');
  });

  it('answers only for the number asked', () => {
    expect(() => parse(page('delivered'), 'JJS1930613')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const otherDetail = page('delivered').replace(`<strong style="text-align: left;">${WAYBILL}</strong>`, '<strong style="text-align: left;">JJS1930613</strong>');
    expect(() => parse(otherDetail)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(page('delivered'), 'J-1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a changed page as a changed reply, and a browser check as a challenge', async () => {
    expect(() => parse('<html><body>维护中</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const badClock = page('delivered').replace('2025/3/20 14:14:01', '2025/3/32 14:14:01');
    expect(() => parse(badClock)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const check = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(check, { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER } as never);
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('maps the firm\'s wordings', () => {
    expect(jiajisongStage('快件已在贵阳市分拨中心承接装车，发往下一站【常州】')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(jiajisongStage('运输中，快件正在送货途中')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(statusMap.stage(null, '已收入，等待装车')).toBe('accepted');
    expect(statusMap.gaps).toEqual([]);
  });
});
