import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { kepponLookupUrl, parseKeppon } from '../huaxintai/keppon.js';
import { adapter, GYJJWL } from './adapter.js';
import { gyjjwlStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const SENT = numbers.records[0]!.number;
const DELIVERED = numbers.records[1]!.number;
const UNKNOWN = '100000000';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
const page = (name: 'delivered' | 'sent' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const parse = (html = page('delivered'), number = DELIVERED) => parseKeppon(html, number, GYJJWL, READ_AT);

describe('Guiyang Jiaji Transport on Keppon\'s tracking page', () => {
  it('asks the platform\'s page under the firm\'s tenant id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'gyjjwl', steps: ['direct', 'retry'], recordsSteps: true });
    expect(instance.recognize).toBeUndefined();
    await expect(instance.track({ number: DELIVERED }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`http://se.keppon.cn:8057/OnlineTrack.aspx?cid=7103&yid=${DELIVERED}`);
    expect(String(url)).toBe(kepponLookupUrl(GYJJWL, DELIVERED));
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the delivered example newest first, on China\'s clock, with who signed beside the rows', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: '2024-07-01T15:47:35+08:00', last_update_local: '2024-07-01T15:47:35', expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2024-07-01T15:47:35', undefined, '已签收', 'delivered'],
      ['2024-07-01T15:26:08', '石家庄市', '货物已完好签收', 'delivered'],
      ['2024-07-01T08:43:18', '石家庄市', '货物已装车派送，预计签收时间：2024-7-1.', 'out_for_delivery'],
      ['2024-06-30T19:08:43', '石家庄市', '车辆到达石家庄分拨中心，预计派送时间：2024-7-1.', 'in_transit'],
      ['2024-06-28T09:43:48', '贵阳市', '车辆已发车，下一站：石家庄分拨中心', 'in_transit'],
      ['2024-06-27T19:02:18', '贵阳市', '车辆到达贵阳分拨中心，准备发往石家庄分拨中心', 'in_transit'],
      ['2024-06-27T18:50:34', undefined, '已发出，准备发往下一站', 'in_transit'],
      ['2024-06-27T09:23:12', '贵阳网点', '已收入，等待装车', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.signed_by).toBe('本人');
    expect(viewerText(result)).not.toContain('签收人');
  });

  it('expects the parcel on the day its newest row plans, until it is delivered', () => {
    // The delivered waybill before its last two rows.
    const coming = (html = page('delivered')) => parse(html.replace(/<tr class="tabr1_sj">(?:(?!<tr class="tabr1_sj">)[\s\S])*?(?:货物已完好签收|已签收,签收人)[\s\S]*?<\/tr>/g, ''));
    expect(coming()).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2024-07-01' });
    // A day that has passed, and one the calendar has not.
    for (const day of ['2024-6-30', '2024-7-32']) expect(coming(page('delivered').replace(/预计签收时间：2024-7-1/, `预计签收时间：${day}`)).expected_delivery, day).toBeNull();
  });

  it('reads the test waybill, handed on to a partner', () => {
    const result = parse(page('sent'), SENT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '已发出，准备发往下一站',
      last_update: '2024-04-01T18:35:46+08:00', last_update_local: '2024-04-01T18:35:46' });
    expect(result.events!.map((event) => [event.location, event.description, event.stage])).toEqual([
      [undefined, '已发出，准备发往下一站', 'in_transit'],
      ['贵阳网点', '已收入，等待装车', 'accepted'],
    ]);
  });

  it('answers only for the number asked', () => {
    expect(() => parse(page('delivered'), '240000338')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const otherDetail = page('delivered').replace(`<strong style="text-align: left;">${DELIVERED}</strong>`, '<strong style="text-align: left;">240000338</strong>');
    expect(() => parse(otherDetail)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(page('delivered'), '2-4')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a changed page as a changed reply, and a browser check as a challenge', async () => {
    expect(() => parse('<html><body>维护中</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const badClock = page('delivered').replace('2024/6/28 9:43:48', '2024/6/31 9:43:48');
    expect(() => parse(badClock)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const check = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(check, { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER } as never);
    await expect(instance.track({ number: DELIVERED }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('maps the firm\'s wordings', () => {
    expect(gyjjwlStage('车辆到达石家庄分拨中心，预计派送时间：2024-7-1.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(gyjjwlStage('货物已装车派送，预计签收时间：2024-7-1.')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(statusMap.stage(null, '已收入，等待装车')).toBe('accepted');
    expect(statusMap.gaps).toEqual([]);
  });
});
