import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, parseQalwl, qalwlUrl, qalwlWording } from './adapter.js';
import { qalwlStage, statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

// The fixture is Kuaidi100's example waybill.
const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = 'QAL260999000017';
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
const page = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const parse = (body = page('delivered'), number = WAYBILL) => parseQalwl(body, number, READ_AT);
const tracker = (...bodies: string[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const body of bodies) fetcher.mockResolvedValueOnce(new Response(body, { status: 200 }));
  return { fetcher, instance: adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never) };
};

describe("Qi'anli Logistics query page", () => {
  it('asks the page for the number in its address through the supplied transport', async () => {
    const { fetcher, instance } = tracker(page('delivered'));
    expect(instance).toMatchObject({ id: 'qalwl', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: ` ${WAYBILL.toLowerCase()} ` }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(`https://www.qalwl.com/info-7-c.html?order_num=${WAYBILL}`);
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first, each row under its label', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '【启安力3部】已签收,已签收', last_update: '2026-09-17T17:34:45+08:00', last_update_local: '2026-09-17T17:34:45',
      expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.location, event.description, event.stage])).toEqual([
      ['2026-09-17T17:34:45', '已签收', undefined, '【启安力3部】已签收,已签收', 'delivered'],
      ['2026-09-17T17:34:30', '回单', undefined, '上传电子回单1张', undefined],
      ['2026-09-17T13:47:08', '已卸车', '郑州市', '【启安力3部】已卸车,快递已到达郑州市网点，已完成卸车', 'in_transit'],
      ['2026-09-16T10:16:15', '已发车', '苏州市', '【启安力3部】已发车,快递已从苏州市网点发出，准备上送往郑州网点', 'in_transit'],
      ['2026-09-15T17:34:27', '已入库', undefined, '【启安力3部】已入库', 'accepted'],
      ['2026-09-15T16:44:53', '外部中转', undefined, '【启安力3部 】货物已转运', undefined],
      ['2026-09-15T16:40:22', '接货', undefined, '【启安力3部】已接货', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier')).toBe(true);
  });

  it('leaves out empty or digit-only brackets, a signer, a plate and anything after a phone number', () => {
    expect(qalwlWording('【启安力3部】已接货【】')).toBe('【启安力3部】已接货');
    expect(qalwlWording('【13800000000】已签收,签收人是张三')).toBe('已签收');
    expect(qalwlWording('【启安力3部】已发车,车牌号:苏E12345,快递已从苏州市网点发出')).toBe('【启安力3部】已发车,快递已从苏州市网点发出');
    expect(qalwlWording('快递已到达郑州市网点，联系电话13800000000，请保持电话畅通')).toBe('快递已到达郑州市网点');
  });

  it('reads who signed for a delivered waybill, and nobody from an empty name or an earlier row', () => {
    const signed = (name: string) => parse(page('delivered').replace('已签收,已签收', `已签收,签收人是${name}`));
    expect(signed('张三')).toMatchObject({ signed_by: '张三', last_status_text: '【启安力3部】已签收' });
    expect(viewerText(signed('张三'))).not.toContain('张三');
    expect(signed('')).not.toHaveProperty('signed_by');
    expect(parse()).not.toHaveProperty('signed_by');
    expect(parse(page('delivered').replace('快递已到达郑州市网点', '签收人是张三,快递已到达郑州市网点'))).not.toHaveProperty('signed_by');
  });

  it('reads the page cut short after its form, or an empty list, as inconclusive', () => {
    expect(() => parse(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    const empty = page('delivered').replace(/<ul class="ul_re">[\s\S]*<\/ul>/u, '<ul class="ul_re">\n</ul>');
    expect(() => parse(empty, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  });

  it('refuses input that is not a waybill number before any request', async () => {
    const { fetcher, instance } = tracker(page('delivered'));
    await expect(instance.track({ number: '苏州' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(instance.track({ number: 'QAL' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a bot check as a challenge and a changed page as a schema failure, never as not found', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    expect(() => parse(check)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    await expect(tracker(check).instance.track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
    expect(() => parse('<html><body>维护中</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A whole page without the list, a row it cannot read, and a clock the calendar has not.
    expect(() => parse(page('delivered').replace('<ul class="ul_re">', '<ul class="list">'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('delivered').replace('<span><b style="color:#e64340;">回单  </b>', '<span>回单 ')))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(page('delivered').replace('2026-09-17 17:34:45', '2026-09-31 17:34:45'))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('opens a waybill from the query page link', () => {
    expect(qalwlUrl(WAYBILL)).toBe(`https://www.qalwl.com/info-7-c.html?order_num=${WAYBILL}`);
    expect(parseTrackingInput(qalwlUrl(WAYBILL))).toMatchObject({ trackingNumber: WAYBILL, carrier: 'qalwl' });
    expect(parseTrackingInput(`http://qalwl.com/info-7-c.html?order_num=${WAYBILL}`)).toMatchObject({ trackingNumber: WAYBILL, carrier: 'qalwl' });
  });

  it('stages every recorded label by the map, and leaves its notices without a stage', () => {
    for (const entry of statuses.entries) {
      expect(qalwlStage(entry.code, '任意')).toEqual(entry.stage ? { stage: entry.stage, source: 'carrier_map' } : null);
      expect(statusMap.stage(entry.code, '任意')).toBe(entry.stage ?? undefined);
    }
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(['外部中转', '回单']);
  });
});
