import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseJinyueReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found-synthetic.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found) as { data: Record<string, unknown> };
const withShipment = (changes: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...changes } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NOW = Date.parse('2026-04-01T00:00:00Z');

describe('Jinyue Freight', () => {
  it('reads the scans newest first on their wall clocks, once each, staged by status key or wording, with the onward number', () => {
    const result = parseJinyueReply(found, ' jy2026030200001 ', NOW);
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location, provider_code, stage])).toEqual([
      ['2026-03-14T15:20:00', '已签收', 'Los Angeles, CA', undefined, 'delivered'],
      ['2026-03-14T08:05:00', 'Out for delivery', 'Los Angeles, CA', 'outForDelivery', 'out_for_delivery'],
      ['2026-03-12T09:30:00', '清关完成', 'Los Angeles', undefined, expect.any(String)],
      ['2026-03-07T02:15:00', '航班已起飞', '上海浦东', 'completed', undefined],
      ['2026-03-05', '货物已入仓', '上海', undefined, undefined],
    ]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: '已签收',
      last_update: null, last_update_local: '2026-03-14T15:20:00', expected_delivery: null, delivery_tracking_number: '1Z999AA10123456784',
      destination_country: 'US', receiver_address: '美国 洛杉矶' });
    expect(result).not.toHaveProperty('delivered_at');
    // The customer or onward number answers too, and an unmapped shipment status leaves the newest moving scan to lead.
    expect(parseJinyueReply(found, 'JY-REF-0001', NOW)).toMatchObject({ status: 'delivered' });
    const moving = parseJinyueReply(withShipment({ status: 'unknown', timeline: (reply.data.timeline as unknown[]).slice(1) }), '1Z999AA10123456784', NOW);
    expect(moving).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(moving).not.toHaveProperty('delivery_tracking_number');
  });

  it('reads the estimated day of a shipment under way, and a destination that is a country alone', () => {
    const moving = (changes: Record<string, unknown>) => parseJinyueReply(withShipment({ status: 'unknown', timeline: (reply.data.timeline as unknown[]).slice(1), ...changes }), 'JY2026030200001', NOW);
    expect(moving({ destination: '美国' })).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-20', destination_country: 'US' });
    expect(moving({ destination: '美国' })).not.toHaveProperty('receiver_address');
    expect(moving({ destination: '洛杉矶', estDelivery: '2026-02-30' })).toMatchObject({ expected_delivery: null, receiver_address: '洛杉矶' });
    const bare = moving({ destination: null, estDelivery: {} });
    expect(bare.expected_delivery).toBeNull();
    for (const field of ['destination_country', 'receiver_address']) expect(bare).not.toHaveProperty(field);
  });

  it('reads the way back as an exception until the sender has the parcel', () => {
    const scans = [{ status: 'returned', description: '已退回', time: '2026-03-20T10:00:00+08:00' }, { status: 'returning', description: '退回中', time: '2026-03-16T10:00:00+08:00' }];
    const read = (status: string, timeline: unknown[]) => parseJinyueReply(withShipment({ status, timeline }), 'JY2026030200001', NOW);
    const back = read('returning', scans.slice(1));
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ stage: 'exception', return_state: 'under_way' }] });
    const returned = read('returned', scans);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(returned.events!.map((event) => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
  });

  it('keeps a stated offset as the scan instant', () => {
    const result = parseJinyueReply(withShipment({ timeline: [
      { status: 'delivered', description: 'Delivered', time: '2026-03-14T15:20:00-07:00', location: 'Los Angeles' },
      { description: 'Departed', time: '2026-03-07T02:15:00+08:00', location: '上海' },
    ] }), 'JY2026030200001', NOW);
    expect(result.events!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-14T15:20:00-07:00', 'Delivered'], ['2026-03-07T02:15:00+08:00', 'Departed']]);
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-03-14T15:20:00-07:00' });
  });

  it('reads its no-waybill answer as not found, a shipment without scans as no history and another answer as inconclusive', () => {
    expect(() => parseJinyueReply(missing, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const timeline of [[], null, [{ time: '2026-03-14 15:20:00' }]]) {
      expect(() => parseJinyueReply(withShipment({ timeline }), 'JY2026030200001', NOW)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of [JSON.stringify({ code: 500, msg: '系统繁忙' }), withShipment({ customerNo: null, waybillNo: 'JY2026030200002', trackNo: '' })]) {
      expect(() => parseJinyueReply(body, 'JY2026030200001', NOW), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseJinyueReply(JSON.stringify({ code: 401, msg: '认证失败' }), 'JY2026030200001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 200, data: [] }), withShipment({ timeline: {} }),
      withShipment({ timeline: ['x'] }), withShipment({ timeline: [{ description: 'x', time: '2026-02-30 15:20:00' }] }),
      withShipment({ timeline: [{ description: 'x', time: '14/03/2026' }] }),
      withShipment({ timeline: [{ description: 'x', time: '2026-05-14 15:20:00' }] })]) {
      expect(() => parseJinyueReply(body, 'JY2026030200001', NOW), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'test 0000 000 001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?no=TEST0000000001&lang=zh-CN`);
    expect(init).toMatchObject({ method: 'GET' });
    for (const number of ['JY2026&no=1', 'ABCDEFGH', 'JY1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'JY2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'JY2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
