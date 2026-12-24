import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, ZHONGBANG } from './adapter.js';
import { statusMap, zhongbangStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = '2099999991';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: 'delivered' | 'not-found') => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('delivered'), number = WAYBILL) => parseLqfast(reply, number, ZHONGBANG, READ_AT);
// The delivered reply with its record's fields changed.
const withRecord = (fields: Record<string, unknown>) => {
  const reply = json('delivered');
  const [record] = JSON.parse(reply.Data2!) as Record<string, unknown>[];
  return { ...reply, Data2: JSON.stringify([{ ...record, ...fields }]) };
};
// The delivered reply with these rows, newest first, in place of its own.
const withRows = (rows: { billdate: string; content: string }[]) => ({ ...json('delivered'), Data: JSON.stringify(rows) });

describe('Zhongbang Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(text('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'zhongbang', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('jgxQlnsGL3NtPq0gLRsLWA==', WAYBILL));
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first, on China\'s clock, with the record\'s people as fields', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '办理提货', last_update: '2024-04-15T11:49:49+08:00', last_update_local: '2024-04-15T11:49:49', expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2024-04-15T11:49:49', '办理提货', 'delivered'],
      ['2024-04-15T11:49:11', '杭州分拨', 'in_transit'],
      ['2024-04-15T11:48:16', '分流出库', 'in_transit'],
      ['2024-04-15T11:42:14', '开单入库', 'accepted'],
    ]);
    expect(result).toMatchObject({ sender_name: '李四', receiver_name: '张三', receiver_address: '收货地址\n太仓', signed_by: '张三' });
    expect(viewerText(result)).not.toMatch(/张三|13[6-9]00000000|收货地址/u);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
  });

  it('drops the plate the tenant\'s truck templates add', () => {
    const result = parse(withRows([
      { billdate: '2024-04-16 09:10:00', content: '【太仓】第1次送货；件数:20；车牌号【苏E00000】' },
      { billdate: '2024-04-16 08:00:00', content: '【太仓】到达卸货' },
      { billdate: '2024-04-15 20:00:00', content: '【昆山】转送至【太仓】；车牌号【苏E00000】' },
      { billdate: '2024-04-15 19:00:00', content: '【昆山】第1次配载发车；件数:20；车牌号【苏E00000】' },
    ]));
    expect(result.events!.map((event) => [event.location, event.description, event.stage])).toEqual([
      ['太仓', '第1次送货；件数:20', 'out_for_delivery'],
      ['太仓', '到达卸货', 'in_transit'],
      ['昆山', '转送至【太仓】', 'in_transit'],
      ['昆山', '第1次配载发车；件数:20', 'in_transit'],
    ]);
    expect(JSON.stringify(result)).not.toContain('苏E');
  });

  it('answers only for the number asked and the firm\'s own waybill', () => {
    expect(() => parse(json('delivered'), '2400002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(json('delivered'), '2400001-20').events).toHaveLength(4);
    expect(() => parse(withRecord({ cygsname: '深圳市另一家物流有限公司' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(withRecord({ cygsname: '' })).events).toHaveLength(4);
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ Sus: true, Data: 'not json', Msg: null, Data2: '[]' })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(json('delivered'), 'ZB-1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a browser check in place of the reply as a challenge', async () => {
    const page = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page, { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER } as never);
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('reads portal links under the firm\'s company id', () => {
    expect(parseTrackingInput(`https://wx.lqfast.com/wx/waybillquery/#/waybillquery/orderDetail?seek=${WAYBILL}&companyid=jgxQlnsGL3NtPq0gLRsLWA%3D%3D`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'zhongbang' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=jgxQlnsGL3NtPq0gLRsLWA%3D%3D&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'zhongbang' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('zhongbang');
  });

  it('maps the firm\'s wordings and leaves the receipt\'s paperwork open', () => {
    expect(zhongbangStage('杭州分拨')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(zhongbangStage('办理提货')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(zhongbangStage('签收回单')).toBeNull();
    expect(statusMap.stage(null, '开单入库')).toBe('accepted');
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['签收回单', '寄出回单', '收到回单', '返厂回单']);
  });
});
