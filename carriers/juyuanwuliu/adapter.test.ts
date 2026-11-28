import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, JUYUAN } from './adapter.js';
import { juyuanStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

// The fixture is Kuaidi100's example waybill.
const WAYBILL = numbers.records[0]!.number;
const UNKNOWN = '1999999999';
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: 'in-transit' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: 'in-transit' | 'not-found') => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('in-transit'), number = WAYBILL) => parseLqfast(reply, number, JUYUAN, READ_AT);
const tracker = (body: string, status = 200) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
  return { fetcher, instance: adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never) };
};

describe('Juyuan Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const { fetcher, instance } = tracker(text('in-transit'));
    expect(instance).toMatchObject({ id: 'juyuanwuliu', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('qZJ95M+X79Zm18r4Z8kW4g==', WAYBILL));
    expect(new URL(String(url)).searchParams.get('companyid')).toBe('qZJ95M+X79Zm18r4Z8kW4g==');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the example newest first', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: '货物到达长沙分拨中心', last_update: '2025-03-07T10:39:37+08:00', last_update_local: '2025-03-07T10:39:37',
      expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2025-03-07T10:39:37', '货物到达长沙分拨中心', 'in_transit'],
      ['2025-03-06T17:47:41', '已分流出库', 'in_transit'],
      ['2025-03-05T20:49:58', '从贵阳配载中心发车', 'in_transit'],
      ['2025-03-05T18:24:38', '贵阳(贵阳)已开单入库', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
  });

  it('finds the waybill by its own number or cargo number, and reads the portal\'s refusal as not found', () => {
    expect(parse(json('in-transit'), `${WAYBILL}-18`).events).toHaveLength(4);
    expect(() => parse(json('in-transit'), '900137232')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses input that is not a waybill or cargo number before any request', async () => {
    const { fetcher, instance } = tracker(text('in-transit'));
    await expect(instance.track({ number: '贵阳' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(instance.track({ number: '1234' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a bot check as a challenge and a changed reply as a schema failure, never as not found', async () => {
    await expect(tracker('<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>').instance
      .track({ number: WAYBILL }, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker('<html><body>维护中</body></html>').instance.track({ number: WAYBILL }, { budgetMs: 5000 }))
      .rejects.toMatchObject({ kind: 'schema' });
    expect(() => parse({ ...json('in-transit'), Data: '{"rows":[]}' })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse({ ...json('in-transit'), Data: '[{"billdate":"2025-02-30 10:00:00","content":"已分流出库"}]' }))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('takes portal links under its company id only', () => {
    const page = 'https://wx.lqfast.com/Pub/UnitListDetail?companyid=qZJ95M%2BX79Zm18r4Z8kW4g%3D%3D&unit=';
    expect(parseTrackingInput(`${page}${WAYBILL}`)).toMatchObject({ trackingNumber: WAYBILL, carrier: 'juyuanwuliu' });
    expect(parseTrackingInput(`https://wx.lqfast.com/wx/waybillquery/#/?companyid=qZJ95M+X79Zm18r4Z8kW4g==&unit=${WAYBILL}`))
      .toMatchObject({ trackingNumber: WAYBILL, carrier: 'juyuanwuliu' });
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('juyuanwuliu');
  });

  it('stages every recorded wording by the map', () => {
    for (const entry of statuses.entries) {
      const wording = entry.wording.replaceAll('…', '长沙');
      expect(juyuanStage(wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMap.stage(null, wording)).toBe(entry.stage);
    }
  });
});
