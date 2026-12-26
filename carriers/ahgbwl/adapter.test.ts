import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, SHUNSHANFA } from './adapter.js';
import { shunshanfaStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const SORTED_LATE = numbers.records[1]!.number;
const UNKNOWN = '2099999993';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
type Fixture = 'delivered' | 'sorted-after-pickup' | 'not-found';
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Fixture) => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('delivered'), number = WAYBILL) => parseLqfast(reply, number, SHUNSHANFA, READ_AT);
// The delivered reply with its record's fields changed.
const withRecord = (fields: Record<string, unknown>) => {
  const reply = json('delivered');
  const [record] = JSON.parse(reply.Data2!) as Record<string, unknown>[];
  return { ...reply, Data2: JSON.stringify([{ ...record, ...fields }]) };
};
const rows = (result: ReturnType<typeof parse>) => result.events!.map((event) => [event.local_time, event.location, event.description, event.stage]);

describe('Shunshanfa Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(text('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'ahgbwl', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('rOPbM4rH3HB9GgJweZ2fvA==', WAYBILL));
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first, on China\'s clock, with the parties and the signer as fields', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '办理提货', last_update: '2024-01-26T16:30:22+08:00', last_update_local: '2024-01-26T16:30:22', expected_delivery: null }));
    expect(rows(result)).toEqual([
      ['2024-01-26T16:30:22', '无锡', '办理提货', 'delivered'],
      ['2024-01-26T15:27:22', '无锡', '分流出库', undefined],
      ['2024-01-17T15:29:48', undefined, '已签收', 'delivered'],
      ['2024-01-16T12:54:00', '无锡', '开单入库', 'accepted'],
    ]);
    expect(result).toMatchObject({ sender_name: '李四', receiver_name: '张三', signed_by: '张三' });
    // The arrival town alone is no address.
    expect(result).not.toHaveProperty('receiver_address');
    expect(viewerText(result)).not.toMatch(/张三|签收人|13[89]00000000/u);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier')).toBe(true);
  });

  it('keeps a waybill signed for, as the portal heads it, when the sorting row is entered after the pickup', () => {
    const result = parse(json('sorted-after-pickup'), SORTED_LATE);
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '分流出库', last_update: '2024-01-26T16:01:21+08:00' }));
    expect(rows(result)).toEqual([
      ['2024-01-26T16:01:21', '无锡', '分流出库', undefined],
      ['2024-01-23T16:39:28', '无锡', '办理提货', 'delivered'],
      ['2024-01-20T16:35:05', undefined, '预计21号到货', undefined],
      ['2024-01-19T15:43:00', '无锡', '开单入库', 'accepted'],
    ]);
    expect(result.signed_by).toBe('张三');
    expect(viewerText(result)).not.toContain('张三');
  });

  it('answers only for the number asked and the firm\'s own waybill', () => {
    expect(() => parse(json('delivered'), '1000004')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(json('delivered'), 'SX0116-001-3').events).toHaveLength(4);
    expect(() => parse(withRecord({ cygsname: '深圳市另一家物流有限公司' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(withRecord({ cygsname: '' })).events).toHaveLength(4);
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ Sus: true, Data: 'not json', Msg: null, Data2: '[]' })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(json('delivered'), 'SX-1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a browser check in place of the reply as a challenge', async () => {
    const page = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page, { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER } as never);
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('reads portal links under the firm\'s company id', () => {
    expect(parseTrackingInput(`https://wx.lqfast.com/wx/waybillquery/#/?companyid=rOPbM4rH3HB9GgJweZ2fvA==&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'ahgbwl' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=rOPbM4rH3HB9GgJweZ2fvA%3D%3D&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'ahgbwl' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('ahgbwl');
  });

  it('maps the firm\'s wordings and leaves the late sorting row open', () => {
    // The day the freight is expected is a forecast: it keeps the stage before it.
    expect(shunshanfaStage('预计21号到货')).toBeNull();
    expect(statusMapAnswer({ carrier: 'ahgbwl', description: '预计21号到货' })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    expect(shunshanfaStage('办理提货')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(shunshanfaStage('分流出库')).toBeNull();
    expect(statusMap.stage(null, '开单入库')).toBe('accepted');
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['预计…到货', '分流出库']);
  });
});
