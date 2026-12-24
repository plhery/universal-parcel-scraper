import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, JIACHI } from './adapter.js';
import { jiachiStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = '2099999992';
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: 'delivered' | 'not-found') => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('delivered'), number = WAYBILL) => parseLqfast(reply, number, JIACHI, READ_AT);
// The delivered reply with its record's fields changed.
const withRecord = (fields: Record<string, unknown>) => {
  const reply = json('delivered');
  const [record] = JSON.parse(reply.Data2!) as Record<string, unknown>[];
  return { ...reply, Data2: JSON.stringify([{ ...record, ...fields }]) };
};
// The delivered reply with its newest row's text changed.
const withNewest = (content: string) => {
  const reply = json('delivered');
  const [newest, ...rest] = JSON.parse(reply.Data!) as Record<string, unknown>[];
  return { ...reply, Data: JSON.stringify([{ ...newest, content }, ...rest]) };
};

describe('Jiachi Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(text('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'jiachi56', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('1WB/T7X/vcOOPd/8KEO01A==', WAYBILL));
    expect(String(url)).toContain('companyid=1WB%2FT7X%2FvcOOPd%2F8KEO01A%3D%3D');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first, its clock without leading zeros padded, from the rows rather than the record\'s state', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已经由签收', last_update: '2025-06-04T15:26:56+08:00', last_update_local: '2025-06-04T15:26:56', expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2025-06-04T15:26:56', '已经由签收', 'delivered'],
      ['2025-06-03T23:35:46', '已分流出库', 'in_transit'],
      ['2025-06-03T23:22:26', '深圳(深圳)已开单入库', 'accepted'],
    ]);
    expect(result).toMatchObject({ sender_name: '李四', receiver_name: '张三' });
    expect(result).not.toHaveProperty('signed_by');
    expect(viewerText(result)).not.toMatch(/张三|0{8}/u);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map' && event.location === undefined)).toBe(true);
  });

  it('reads a signer the row names and drops them from its words', () => {
    const result = parse(withNewest('已经由张三签收'));
    expect(result.events![0]).toMatchObject({ description: '已经签收', stage: 'delivered' });
    expect(result.signed_by).toBe('张三');
    expect(viewerText(result)).not.toContain('张三');
  });

  it('answers only for the number asked and the firm\'s own waybill', () => {
    expect(() => parse(json('delivered'), '31865455')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(json('delivered'), '31865454-200').events).toHaveLength(3);
    expect(() => parse(withRecord({ cygsname: '深圳市另一家物流有限公司' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(withRecord({ cygsname: '' })).events).toHaveLength(3);
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ Sus: true, Data: 'not json', Msg: null, Data2: '[]' })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(json('delivered'), 'JC-1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a browser check in place of the reply as a challenge', async () => {
    const page = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page, { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER } as never);
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('reads portal links under the firm\'s company id, bare and encoded', () => {
    expect(parseTrackingInput(`https://wx.lqfast.com/wx/waybillquery/#/?companyid=1WB/T7X/vcOOPd/8KEO01A==&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'jiachi56' });
    expect(parseTrackingInput(`https://wx.lqfast.com/wx/waybillquery/#/waybillquery/orderDetail?seek=${WAYBILL}&companyid=1WB%2FT7X%2FvcOOPd%2F8KEO01A%3D%3D`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'jiachi56' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=1WB%2FT7X%2FvcOOPd%2F8KEO01A%3D%3D&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'jiachi56' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('jiachi56');
  });

  it('maps the firm\'s wordings', () => {
    expect(jiachiStage('深圳(深圳)已开单入库')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(jiachiStage('已经由签收')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(statusMap.stage(null, '已分流出库')).toBe('in_transit');
    expect(statusMap.gaps).toEqual([]);
  });
});
