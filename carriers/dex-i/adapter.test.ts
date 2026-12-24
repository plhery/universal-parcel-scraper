import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDexIReply } from './parser.js';
import { dexIStage, ESTIMATE_WORDING, RETURN_WORDING } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const row = JSON.parse(found)[0];
const withRow = (changes: Record<string, unknown>) => JSON.stringify([{ ...row, ...changes }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DEX-I', () => {
  it('reads the scans newest first at their wall clocks and places, once each, staged by the shared wording rules', () => {
    const result = parseDexIReply(found, ' dx2026030200001 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-14T16:32:05', '已签收', 'Singapore', 'delivered'],
      ['2026-03-14T09:05:41', '派送中', 'Singapore', 'out_for_delivery'],
      ['2026-03-10T22:15:00', '清关完成', 'Singapore', 'in_transit'],
      ['2026-03-06T01:20:00', '航班已起飞', 'Guangzhou', 'in_transit'],
      ['2026-03-04T11:12:00', 'Shipment information received', undefined, 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已签收', last_update: null, last_update_local: '2026-03-14T16:32:05', expected_delivery: null });
    // Without the signed flag, the scans set the stage; epoch milliseconds and offsets are instants.
    const moving = parseDexIReply(withRow({ isSign: false, trackingItemList: [
      { actionTime: 1_773_480_600_000, displayStatus: '清关完成', location: 'Singapore' },
      { actionTime: '2026-03-06T01:20:00+08:00', displayStatus: '航班已起飞', location: 'Guangzhou' }] }), 'DX2026030200001');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-03-14T09:30:00.000Z' });
    expect(moving.events![1]).toMatchObject({ time: '2026-03-05T17:20:00.000Z' });
  });

  it("reads a public parcel's reply: UTC instants, repeated scans once, and DEX-I's wordings staged by its map", () => {
    const result = parseDexIReply(fixture('public-sample.json'), 'WM13146287085');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '派送完成',
      last_update: '2022-01-22T04:06:00.000Z', expected_delivery: null, service_name: '空运' });
    expect(result).not.toHaveProperty('signed_by');
    expect(result.events).toHaveLength(26);
    const pick = (index: number) => {
      const { time, local_time, description, location, stage, stage_source } = result.events!.at(index)!;
      return [time, local_time, description, location, stage, stage_source];
    };
    expect([0, 1, 7, 12, 15, 20, -2, -1].map(pick)).toEqual([
      ['2022-01-22T04:06:00.000Z', undefined, '派送完成', 'CHX', 'delivered', 'carrier_map'],
      ['2022-01-22T00:30:00.000Z', undefined, '出外派送', 'CHX', 'out_for_delivery', 'carrier_map'],
      ['2022-01-20T07:21:00.000Z', undefined, '货物转交派送', 'MALAYSIA', 'in_transit', 'carrier_map'],
      ['2022-01-05T06:00:00.000Z', undefined, '正在清关中', 'MALAYSIA', 'customs', 'carrier_map'],
      // An estimated arrival moves nothing.
      ['2022-01-03T08:32:00.000Z', undefined, '预计到达', 'MALAYSIA', undefined, undefined],
      ['2021-12-16T03:13:00.000Z', undefined, '装载完成', 'GUANGZHOU, CHINA', 'accepted', 'carrier_map'],
      ['2021-12-14T13:36:00.000Z', undefined, '货物到仓', 'GUANGZHOU, CHINA', 'accepted', 'carrier_map'],
      // "Returned to the sender" before the warehouse's receipt, on a parcel then shipped and delivered.
      ['2021-12-14T11:18:00.000Z', undefined, '退回发货人', 'GUANGZHOU, CHINA', undefined, undefined],
    ]);
  });

  it('reads who received a delivered parcel, and nobody before', () => {
    const received = (isSign: boolean) => parseDexIReply(withRow({ isSign, displayShippingMethodName: '', trackingItemList: [
      { actionTime: '2026-03-14T08:32:05Z', displayStatus: isSign ? '派送完成' : '出外派送', location: 'CHX', receivedBy: 'Ann Example' }] }), 'DX2026030200001');
    expect(received(true)).toMatchObject({ current_stage: 'delivered', signed_by: 'Ann Example' });
    expect(viewerText(received(true))).not.toContain('Ann Example');
    expect(received(false)).not.toHaveProperty('signed_by');
    expect(received(true)).not.toHaveProperty('service_name');
  });

  it("stages every wording DEX-I's replies show, and leaves the estimate and the early return as gaps", () => {
    for (const entry of statuses.entries) {
      expect(dexIStage(entry.wording), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'dex-i', description: entry.wording }), entry.wording).toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
    for (const wording of [ESTIMATE_WORDING, RETURN_WORDING]) {
      expect(dexIStage(wording), wording).toBeUndefined();
      expect(statusMapAnswer({ carrier: 'dex-i', description: wording }), wording).toMatchObject({ kind: 'intentional_gap' });
    }
  });

  it('reads an empty array as not found, a row without scans as no history and a reply for another number as inconclusive', () => {
    expect(() => parseDexIReply(missing, 'DXZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDexIReply(withRow({ trackingItemList: [] }), 'DX2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDexIReply(withRow({ trackingItemList: null }), 'DX2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDexIReply(withRow({ trackingNumber: 'DX2026030200002' }), 'DX2026030200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 500, message: 'error' }), withRow({ trackingItemList: {} }),
      withRow({ trackingItemList: ['x'] }), withRow({ trackingItemList: [{ actionTime: '14/03/2026 10:32', displayStatus: '派送中' }] }),
      withRow({ trackingItemList: [{ actionTime: '2026-02-30 10:32:00', displayStatus: '派送中' }] })]) {
      expect(() => parseDexIReply(body, 'DX2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'dxzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('DXZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: '["DXZZ00000001"]' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('DX2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['DX2026","DX1', 'ABCDEFGH', 'DX1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'DX2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'DX2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
