import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, HAOKANG } from './adapter.js';
import { haokangStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = '2099999995';
const READ_AT = Date.parse('2026-12-01T12:00:00Z');
type Fixture = 'in-transit' | 'not-found';
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Fixture) => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('in-transit'), number = WAYBILL) => parseLqfast(reply, number, HAOKANG, READ_AT);
// The sample reply with its record's fields changed.
const withRecord = (fields: Record<string, unknown>) => {
  const reply = json('in-transit');
  const [record] = JSON.parse(reply.Data2!) as Record<string, unknown>[];
  return { ...reply, Data2: JSON.stringify([{ ...record, ...fields }]) };
};
const rows = (result: ReturnType<typeof parse>) => result.events!.map((event) => [event.local_time, event.location, event.description, event.stage]);

describe('Haokang Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(text('in-transit'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'haokangwl', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('+/6oBIYETGC0KFVIdcjA1Q==', WAYBILL));
    expect(String(url)).toContain('companyid=%2B%2F6oBIYETGC0KFVIdcjA1Q%3D%3D&unit=');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the sample newest first, on China\'s clock, with the parties as fields and without the site\'s phone', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '预计2月27号到达站点', last_update: '2025-02-24T14:19:18+08:00', last_update_local: '2025-02-24T14:19:18', expected_delivery: null }));
    expect(rows(result)).toEqual([
      ['2025-02-24T14:19:18', undefined, '预计2月27号到达站点', undefined],
      ['2025-02-24T13:25:57', undefined, '已分流出库', 'in_transit'],
      ['2025-02-23T13:24:47', undefined, '四川成都(四川成都)已开单入库', 'accepted'],
    ]);
    expect(result).toMatchObject({ sender_name: '李四', receiver_name: '张三' });
    expect(result).not.toHaveProperty('courier_phone');
    expect(viewerText(result)).not.toMatch(/电话|0551|张三|13900000000|配件/u);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier')).toBe(true);
  });

  it('answers only for the number asked and the firm\'s own waybill', () => {
    expect(() => parse(json('in-transit'), '25022321')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(json('in-transit'), `${WAYBILL}-2`).events).toHaveLength(3);
    expect(() => parse(withRecord({ cygsname: '成都市另一家物流有限公司' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(withRecord({ cygsname: '' })).events).toHaveLength(3);
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a browser check in place of the reply as a challenge', async () => {
    const page = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page, { status: 200 }));
    await expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never).track({ number: WAYBILL }, { budgetMs: 5000 }))
      .rejects.toMatchObject({ kind: 'challenge' });
  });

  it('takes the firm\'s names and reads portal links under its company id, its plus sign bare or encoded', () => {
    for (const name of ['Haokang Logistics', '豪康物流', '成都市豪康物流有限公司']) expect(carrierIdFromName(name), name).toBe('haokangwl');
    for (const link of [
      `https://wx.lqfast.com/Pub/UnitListDetail?companyid=%2B%2F6oBIYETGC0KFVIdcjA1Q%3D%3D&unit=${WAYBILL}`,
      `https://wx.lqfast.com/Pub/UnitListDetail?companyid=+/6oBIYETGC0KFVIdcjA1Q==&unit=${WAYBILL}`,
      `https://wx.lqfast.com/wx/waybillquery/#/?companyid=+/6oBIYETGC0KFVIdcjA1Q==&unit=${WAYBILL}`,
    ]) expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: WAYBILL, carrier: 'haokangwl' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('haokangwl');
  });

  it('maps the firm\'s wordings, and the app reads the map', () => {
    // The day it is expected at the site is a forecast: it keeps the stage before it.
    expect(haokangStage('预计3月1号到达站点')).toBeNull();
    expect(statusMapAnswer({ carrier: 'haokangwl', description: '预计3月1号到达站点' })).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    expect(haokangStage('广东广州(广东广州)已开单入库')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(statusMap.stage(null, '已分流出库')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'haokangwl', providerCode: null, description: '已分流出库' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
});
