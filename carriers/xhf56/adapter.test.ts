import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lqfastLookupUrl, parseLqfast } from '../anjiexin56/lqfast.js';
import { adapter, XINHONGFU } from './adapter.js';
import { xinhongfuStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The found reply is synthetic: the platform's layout with the firm's row templates filled in.
const WAYBILL = '2099999990';
const UNKNOWN = '1999999999';
const READ_AT = Date.parse('2026-12-01T12:00:00Z');
type Reply = { Sus: boolean; Data: string | null; Msg: string | null; Data2: string | null; [key: string]: unknown };
const text = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: 'delivered' | 'not-found') => JSON.parse(text(name)) as Reply;
const parse = (reply: unknown = json('delivered'), number = WAYBILL) => parseLqfast(reply, number, XINHONGFU, READ_AT);

describe('Xinhongfu Logistics on Lanqiao\'s waybill portal', () => {
  it('asks the portal under the firm\'s own company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(text('delivered'), { status: 200 }));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' } as never);
    expect(instance).toMatchObject({ id: 'xhf56', steps: ['direct', 'retry'], recordsSteps: true });
    await expect(instance.track({ number: WAYBILL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lqfastLookupUrl('yYrbhXql+4KNKqYlXwwSdg==', WAYBILL));
    expect(String(url)).toContain('companyid=yYrbhXql%2B4KNKqYlXwwSdg%3D%3D');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
  });

  it('reads the firm\'s row templates newest first, without the signer and the plates in their words', () => {
    const result = parse();
    expect(result).toEqual(expect.objectContaining({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '办理提货', last_update: '2026-11-21T16:05:00+08:00', last_update_local: '2026-11-21T16:05:00', expected_delivery: null }));
    expect(result.events!.map((event) => [event.local_time, event.location ?? null, event.description, event.stage])).toEqual([
      ['2026-11-21T16:05:00', '石家庄', '办理提货', 'delivered'],
      ['2026-11-21T09:12:00', '石家庄', '第1次送货；件数:2', 'out_for_delivery'],
      ['2026-11-21T06:40:00', '石家庄', '到达卸货', 'in_transit'],
      ['2026-11-19T21:30:00', '布吉', '第1次配载发车；件数:2', 'in_transit'],
      ['2026-11-19T18:02:00', '布吉', '分流出库', 'in_transit'],
      ['2026-11-19T15:20:00', '龙岗', '短驳至【布吉】', 'in_transit'],
      ['2026-11-19T14:03:00', '龙岗', '开单入库', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time_zone === 'Asia/Shanghai' && event.time_zone_basis === 'carrier'
      && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.signed_by).toBe('张三');
    expect(viewerText(result)).not.toMatch(/张三|签收人|[粤冀][AB]0{5}|车牌/);
  });

  it('finds the waybill by its own number, and reads the portal\'s refusal as not found', () => {
    expect(() => parse(json('delivered'), '2099999991')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ ...json('not-found'), Msg: '解码失败' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes portal links under its company id only, with its plus sign escaped or not', () => {
    for (const id of ['yYrbhXql%2B4KNKqYlXwwSdg%3D%3D', 'yYrbhXql+4KNKqYlXwwSdg==']) {
      expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=${id}&unit=${WAYBILL}`))
        .toMatchObject({ trackingNumber: WAYBILL, carrier: 'xhf56' });
    }
    expect(parseTrackingInput(`https://wx.lqfast.com/Pub/UnitListDetail?companyid=AnotherTenant%3D%3D&unit=${WAYBILL}`).carrier)
      .not.toBe('xhf56');
  });

  it('stages every recorded wording by the map and leaves the receipt\'s paperwork open', () => {
    for (const entry of statuses.entries) {
      const wording = entry.wording.replaceAll('…', '2');
      if ('unmapped' in entry) {
        expect(xinhongfuStage(wording)).toBeNull();
        continue;
      }
      expect(xinhongfuStage(wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMap.stage(null, wording)).toBe(entry.stage);
    }
  });
});
