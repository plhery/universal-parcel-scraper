import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// A made-up number, and the tracker's answer for it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = `[{"no":"${UNKNOWN}","status":"查询不到","fromCountry":"","toCountry":"","lastDetail":"","updateTime":"","details":[],"days":""}]`;
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Huiyangda International Logistics', () => {
  it('takes the forwarder’s names, offers itself for its own layout and reads the number out of a link to its tracker', () => {
    for (const name of ['Huiyangda International Logistics', 'HYD', 'HYD Logistics', '汇洋达物流', '汇洋达国际物流', '深圳市汇洋达国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('huiyangda');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('huiyangda');
    // In the shape of a parcel the app tracked that Huiyangda's tracker answered: HYD, ten digits and two letters.
    expect(detectCarrierMatch('HYD9999999998QN')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['huiyangda'] });
    expect(recognitionAskedCarriers('HYD9999999998QN')).toContain('huiyangda');
    for (const number of ['HYD999999998QN', 'HYD99999999998QN', 'HYD9999999998Q1', 'HYE9999999998QN']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('huiyangda');
    }
    expect(parseTrackingInput(`https://api.szhydo.cn/index/tracknumber/track?nos=${UNKNOWN}`)).toMatchObject({ trackingNumber: UNKNOWN, carrier: 'huiyangda' });
  });

  it('asks its own tracker of CTTYEX’s system for the whole number, and reads the system’s unknown answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://api.szhydo.cn/index/tracknumber/getTrackingByNos?nos=${UNKNOWN}`);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('stages the last mile by the system’s wording when the tracker leaves the town in lower case at its start', async () => {
    const rows = [['2026-03-12 17:52:08', 'sample town, 00000, Delivered'], ['2026-03-09 01:01:21', 'sample town, package is on the way'],
      ['2026-03-05 02:41:33', 'sample town, Leaving the sorting center'], ['2026-03-04 14:45:38', 'Arrive sample town, at the sorting and distribution center'],
      ['2026-03-02 11:48:54', 'Leave the processing center and transport to sample town processing center']];
    const found = JSON.stringify([{ no: UNKNOWN, status: '运输途中', fromCountry: '中国', toCountry: '西班牙', lastDetail: '', updateTime: '',
      details: rows.map(([time, content]) => ({ create_time: time, content })) }]);
    const result = await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(found)))).track({ number: UNKNOWN });
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([['delivered', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map']]);
    expect(result).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    for (const [description, stage] of [['Arrive sample town, at the sorting and distribution center', 'in_transit'],
      ['sample town, package is on the way', 'in_transit'], ['sample town, , Delivered', 'delivered'], ['sample town, 00000, Delivered', 'delivered']] as const) {
      expect(statusMap.stage(null, normalizeStatusWording(description)), description).toBe(stage);
    }
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    // A wording the system does not know stays unread after a town too.
    expect(statusMap.stage(null, 'sample town, sample note')).toBeUndefined();
  });

  it('reads a moved route as a transport failure, never as not found', async () => {
    const moved = vi.fn<typeof fetch>().mockResolvedValue(reply('', 404));
    await expect(adapter(environment(moved)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
  });
});
