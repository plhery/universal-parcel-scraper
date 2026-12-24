import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, YULONG } from './adapter.js';
import { statusMap, yulongStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = '1117599999';
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: 'delivered' | 'not-found') => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('delivered'), number = WAYBILL) => parseLqfast(reply, number, YULONG, READ_AT);
// The delivered reply with its record's fields changed.
const withRecord = (fields: Record<string, unknown>) => {
  const reply = json('delivered');
  const [record] = JSON.parse(reply.Data2!) as Record<string, unknown>[];
  return { ...reply, Data2: JSON.stringify([{ ...record, ...fields }]) };
};

describe('Yulong Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(text('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'yulongwuliu', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('+8w8Ub/lhA6yLf1TWLD5DA==', WAYBILL));
    expect(String(url)).toContain('companyid=%2B8w8Ub%2FlhA6yLf1TWLD5DA%3D%3D');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first, on China\'s clock, without the signer in their words', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '办理提货', last_update: '2025-04-28T18:05:24+08:00', last_update_local: '2025-04-28T18:05:24', expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2025-04-28T18:05:24', '广州', '办理提货', 'delivered'],
      ['2025-04-28T17:56:39', undefined, '已到货', 'in_transit'],
      ['2025-04-26T17:55:48', undefined, '已发车，预计27号到达', 'in_transit'],
      ['2025-04-26T17:54:33', '龙川', '分流出库', 'in_transit'],
      ['2025-04-25T15:54:00', '龙川', '开单入库', 'accepted'],
    ]);
    expect(result.signed_by).toBe('张三');
    expect(viewerText(result)).not.toContain('张三');
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
  });

  it('answers only for the number asked and the firm\'s own waybill', () => {
    expect(() => parse(json('delivered'), '1117585')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(withRecord({ cygsname: '深圳市另一家物流有限公司' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parse(withRecord({ cygsname: '' })).events).toHaveLength(5);
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ Sus: true, Data: 'not json', Msg: null, Data2: '[]' })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(json('delivered'), 'YL-1')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('reads a browser check in place of the reply as a challenge', async () => {
    const page = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(page, { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER } as never);
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('reads portal links under the firm\'s company id, as the site writes it and encoded', () => {
    expect(parseTrackingInput(`https://wx.lqfast.com/wx/waybillquery/#/?companyid=+8w8Ub/lhA6yLf1TWLD5DA==&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'yulongwuliu' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=%2B8w8Ub%2FlhA6yLf1TWLD5DA%3D%3D&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'yulongwuliu' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('yulongwuliu');
  });

  it('maps the firm\'s wordings', () => {
    expect(yulongStage('已发车，预计27号到达')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(yulongStage('办理提货')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(statusMap.stage(null, '开单入库')).toBe('accepted');
    expect(statusMap.gaps).toEqual([]);
  });
});
