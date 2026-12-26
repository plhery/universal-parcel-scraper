import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { jingshengxinPlace, jingshengxinStage } from './status.js';

// Made-up numbers, and the tenant's answers for them.
const UNKNOWN = 'TEST0000000001';
const SAMPLE = 'J2026099999990';
const NOT_FOUND = JSON.stringify({ code: 0, data: [], count: 0 });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
// A synthetic search entry and timeline in the platform's layout, worded as the line's rows are, newest first.
const LIST = JSON.stringify({ code: 0, count: 1, data: [{ pkid: 99, systemnumber: SAMPLE, waybillnumber: SAMPLE, countrycode: 'AU', zipcode: '', fbanumber: '' }] });
const row = (clock: string, wording: string) =>
  `<li class="trackitem"><span class="trackdate">${clock}</span><span class="tracklocation"></span><span class="trackinfo">${wording}</span></li>`;
const ITEM = `<div class="t6-track-detail" id="track-item-data-${SAMPLE}"><ul class="layui-timeline">${[
  row('2026-11-27 16:42:09', '【已推送澳洲服务商】Shipping Information Received'),
  row('2026-11-27 16:42:00', '【口岸拆包】Deconsolidation has been done, waiting for despatch'),
  row('2026-11-20 11:05:00', '【澳洲海关已放行】Shipment cleared'),
  row('2026-10-07 13:51:26', '清关中 Customs held(HV)'),
  row('2026-09-25 20:33:12', '【ATD】大船启航，船名航次：EXAMPLE VESSEL/001S'),
  row('2026-09-15 10:48:55', '订单创建Order Created'),
  row('2026-09-14 16:07:43', '货件已揽收.'),
  row('2026-09-13 11:26:20', '已预报货件.'),
].join('')}</ul></div>`;
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jingshengxin International Supply Chain', () => {
  it('takes the line’s names, and offers itself low for J, a year and month, and seven digits alone', () => {
    for (const name of ['Jingshengxin International Supply Chain', '景盛鑫国际供应链', 'JSX']) expect(carrierIdFromName(name), name).toBe('jingshengxin');
    expect(detectCarrierMatch(SAMPLE)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jingshengxin'] });
    for (const number of [UNKNOWN, 'J2026139999990', 'J2026009999990', 'J1926099999990', 'J202609999999', 'J20260999999901', 'JJ2026099999990', 'K2026099999990']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('jingshengxin');
    }
  });

  it('reads the hand-off to the Australian delivery service after customs as in transit, and the line’s first rows by its own map', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply(LIST))
      .mockResolvedValueOnce(new Response(ITEM, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const result = await adapter(environment(fetcher)).track({ number: SAMPLE });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'AU' });
    expect(result.events!.map((event) => event.stage)).toEqual(
      ['in_transit', 'in_transit', 'in_transit', 'customs', 'in_transit', 'accepted', 'accepted', 'registered']);
    expect(String(fetcher.mock.calls[1]![0])).toBe('http://120.76.43.89:8480/trackItem');
  });

  it('places the Australian delivery service’s rows in the depot or town they open with, on its clock', async () => {
    const item = ITEM.replace('<li', `${row('2026-12-03 11:20:00', '【MOUNT SHERIDAN QLD】 【已送达】Delivered')}${
      row('2026-12-03 07:10:00', '【DARRA QLD】【开始派送】On board for delivery')}<li`);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(LIST))
      .mockResolvedValueOnce(new Response(item, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const result = await adapter(environment(fetcher)).track({ number: SAMPLE });
    expect(result.events!.slice(0, 3).map((event) => [event.local_time, event.time_zone, event.location, event.description, event.stage])).toEqual([
      ['2026-12-03T11:20:00', 'Australia/Brisbane', 'MOUNT SHERIDAN QLD', '【已送达】Delivered', 'delivered'],
      ['2026-12-03T07:10:00', 'Australia/Brisbane', 'DARRA QLD', '【开始派送】On board for delivery', 'out_for_delivery'],
      ['2026-11-27T16:42:09', 'Asia/Shanghai', undefined, '【已推送澳洲服务商】Shipping Information Received', 'in_transit'],
    ]);
    expect(jingshengxinPlace('【口岸拆包】Deconsolidation has been done, waiting for despatch')).toBeNull();
    for (const wording of ['【SAMPLETOWN QLD】 【转运中】Transferred', '【转运中】Transferred']) expect(jingshengxinStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it('keeps the stage before the day the ship is expected', async () => {
    const forecast = '【ETA】 Estimate arrive at port SYDNEY on 2026-10-06';
    const item = ITEM.replace('<li', `${row('2026-12-01 09:30:00', forecast)}<li`);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(LIST))
      .mockResolvedValueOnce(new Response(item, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const result = await adapter(environment(fetcher)).track({ number: SAMPLE });
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events![0]).toMatchObject({ description: forecast });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(statusMapAnswer({ carrier: 'jingshengxin', description: forecast }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });

  it('searches its own T6 tenant for the whole number, and reads the platform’s empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://120.76.43.89:8480/trackList');
    expect((fetcher.mock.calls[0]![1]!.body as URLSearchParams).get('searchList.waybillnumber')).toBe(UNKNOWN);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
