import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { OLLOGISTIC_API, ollogisticAdapter, ollogisticPlainTenant, ollogisticState, parseOllogisticReply } from './ollogistic.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A synthetic waybill in the layout the tracking page's script reads, and the platform's answer for a made-up number.
const found = fixture('ollogistic-found.json');
const missing = fixture('ollogistic-not-found.json');
const tenant = ollogisticPlainTenant('kuqi', 'Example Forwarder', 'example.ollogistic.com', 42);
const waybill = () => JSON.parse(found) as { data: Record<string, unknown>[] };
const withWaybill = (change: Record<string, unknown>) => {
  const reply = waybill();
  reply.data[0] = { ...reply.data[0], ...change };
  return JSON.stringify(reply);
};
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ollogistic platform', () => {
  it('reads the rows newest first on their wall clocks, with the waybill number as the canonical one', () => {
    const result = parseOllogisticReply(found, ' kq0000000017 ', tenant);
    expect(result.events?.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-11-25T08:30:00', 'Arrived at destination airport', 'Los Angeles', 'in_transit'],
      ['2026-11-21T14:00:00', 'Departed from origin airport', 'Shenzhen', 'in_transit'],
      ['2026-11-20T10:00:00', '货物已入库', '深圳', undefined],
      ['2026-11-19T09:12:00', '订单已预录', undefined, undefined],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Arrived at destination airport',
      last_update: null, last_update_local: '2026-11-25T08:30:00', canonical_tracking_number: 'KQW0000000017' });
    // Asked by its waybill or transfer number, the waybill keeps its own number.
    expect(parseOllogisticReply(found, 'KQW0000000017', tenant).canonical_tracking_number).toBeUndefined();
    expect(parseOllogisticReply(found, 'TRK0000000017', tenant).canonical_tracking_number).toBe('KQW0000000017');
  });

  it('stages by the waybill’s state when no row is read, and keeps a signed-for or returned state', () => {
    const unread = (state: Record<string, unknown>) => withWaybill({ ...state, details: [{ createTime: '2026-11-20 10:00:00', description: '货物已入库', location: '' }] });
    expect(parseOllogisticReply(unread({ wayBillStatus: 1 }), 'KQ0000000017', tenant)).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(parseOllogisticReply(unread({ wayBillStatus: 0, preWayBillStateType: 1 }), 'KQ0000000017', tenant).current_stage).toBe('registered');
    expect(parseOllogisticReply(unread({ wayBillStatus: 0, preWayBillStateType: 4 }), 'KQ0000000017', tenant)).toMatchObject({ status: 'unknown' });
    expect(parseOllogisticReply(withWaybill({ wayBillStatus: 6 }), 'KQ0000000017', tenant)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parseOllogisticReply(withWaybill({ wayBillStatus: 0, preWayBillStateType: 3 }), 'KQ0000000017', tenant).current_stage).toBe('returned');
    expect([[1, 0], [2, 0], [3, 0], [5, 0], [6, 0], [7, 0], [0, 2], [0, 0], [null, null]].map(([status, pre]) => ollogisticState(status, pre)))
      .toEqual(['accepted', 'accepted', 'in_transit', 'in_transit', 'delivered', 'registered', 'accepted', 'registered', 'registered']);
  });

  it('names the courier, the signer, the country and the last-mile carrier with its own number', () => {
    const details = [{ createTime: '2026-11-26 10:00:00', description: '快件已签收，签收人：张三', location: '' },
      { createTime: '2026-11-26 08:00:00', description: '快件正在派送中，派送员：李四，电话：13800000000', location: '' }];
    const result = parseOllogisticReply(withWaybill({ wayBillStatus: 6, tranBillCode: '1Z999AA10123456784', details }), 'KQ0000000017', tenant);
    expect(result).toMatchObject({ signed_by: '张三', courier_name: '李四', courier_phone: '13800000000', destination_country: 'US',
      delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784' });
    expect(viewerText(result)).not.toMatch(/张三|李四|13800000000/);
    // A transfer number that is none of UPS's stays unnamed.
    expect(parseOllogisticReply(found, 'KQ0000000017', tenant)).not.toHaveProperty('delivery_tracking_number');
  });

  it('keeps a time that states its offset as that instant', () => {
    const result = parseOllogisticReply(withWaybill({ details: [{ createTime: '2026-11-25T08:30:00.123+08:00', description: 'Delivered', location: '' }] }), 'KQ0000000017', tenant);
    expect(result.events?.[0]).toMatchObject({ time: '2026-11-25T00:30:00Z' });
    expect(result.last_update).toBe('2026-11-25T00:30:00Z');
  });

  it('reads the unknown-number row as not found, and a refusal or another number as inconclusive', () => {
    expect(() => parseOllogisticReply(missing, 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOllogisticReply(missing, 'TEST0000000002', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseOllogisticReply(JSON.stringify({ code: -200, message: '系统繁忙' }), 'TEST0000000001', tenant)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseOllogisticReply(withWaybill({ details: [] }), 'KQ0000000017', tenant)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseOllogisticReply('<html><title>Just a moment...</title></html>', 'KQ0000000017', tenant)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, data: {} }),
      withWaybill({ details: {} }), withWaybill({ details: [{ createTime: '25/11/2026', description: 'x' }] }),
      withWaybill({ details: [{ createTime: '2026-02-30 10:00:00', description: 'x' }] })]) {
      expect(() => parseOllogisticReply(body, 'KQ0000000017', tenant), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as the tenant’s page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(found, { headers: { 'Content-Type': 'application/json' } }));
    await expect(ollogisticAdapter(tenant)(environment(fetcher)).track({ number: 'KQ0000000017' })).resolves.toMatchObject({ status: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${OLLOGISTIC_API}?branchId=42`);
    expect(init).toMatchObject({ method: 'POST', body: '["KQ0000000017"]' });
    expect(init!.headers).toMatchObject({ 'Content-Type': 'application/json', 'X-Tenant-Domain': 'example.ollogistic.com',
      Referer: 'https://example.ollogistic.com/', Origin: 'https://example.ollogistic.com' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(ollogisticAdapter(tenant)(environment(moved)).track({ number: 'KQ0000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
