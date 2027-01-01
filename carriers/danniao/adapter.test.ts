import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDanniaoReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const wrong = fixture('wrong-number.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (changes: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...changes }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Danniao Express', () => {
  it('suggests Danniao for fifteen digits from 61 or 62 and asks it first only about a parcel in China', () => {
    for (const number of ['611999999999990', '621999999999990']) {
      expect(detectCarrierMatch(number).candidates, number).toContain('danniao');
      expect(recognitionAskedCarriers(number, { countryHint: 'CN' })[0], number).toBe('danniao');
      expect(recognitionAskedCarriers(number, { countryHint: 'FI' }), number).not.toContain('danniao');
      expect(recognitionAskedCarriers(number), number).not.toContain('danniao');
    }
    for (const other of ['631999999999990', '601999999999990', '61199999999999', '6119999999999900']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('danniao');
    }
  });

  it("reads the scans newest first as China times, once each, with the courier and the station's phone and without thanks, staged by action or the shared wording rules", () => {
    const result = parseDanniaoReply(found, ' dn2026030200001 ');
    expect(result.events!.map(({ time, description, location, provider_code, stage }) => [time, description, location, provider_code, stage])).toEqual([
      ['2026-03-14T18:20:11+08:00', '[菜鸟驿站]您已在杭州文三路店完成取件', '杭州市', 'STA_SIGN', 'delivered'],
      ['2026-03-14T10:05:32+08:00', '[菜鸟驿站]您的快件已暂存至杭州文三路店菜鸟驿站，请凭取货码及时领取。如有疑问请联系13800000000', '杭州市', 'STA_INBOUND', 'ready_for_pickup'],
      ['2026-03-14T08:12:40+08:00', '杭州文三路营业部 的派件员【测试员,13800000000】正在为您派件，如有疑问请联系', '杭州市', 'SENT_SCAN', 'out_for_delivery'],
      ['2026-03-13T22:10:00+08:00', '快件已到达【杭州转运中心】', '杭州市', 'ARRIVAL', 'in_transit'],
      ['2026-03-12T23:41:05+08:00', '快件已从【广州转运中心】发出，下一站【杭州转运中心】', '广州市', 'DEPARTURE', 'in_transit'],
      ['2026-03-12T16:02:18+08:00', '广州白云营业部 已揽收', '广州市', 'GOT', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '[菜鸟驿站]您已在杭州文三路店完成取件', last_update: '2026-03-14T18:20:11+08:00',
      delivered_at: '2026-03-14T18:20:11+08:00', expected_delivery: null, timezone: 'Asia/Shanghai' });
    expect(result).toMatchObject({ pickup_point: '杭州文三路店菜鸟驿站', courier_name: '测试员', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/测试员|13800000000/);
    expect(result).not.toHaveProperty('signed_by');
    expect(JSON.stringify(result)).not.toMatch(/感谢/);
    const waiting = parseDanniaoReply(withRow({ logisticsStatus: 'DELIVERING', fullTraceDetail: row.fullTraceDetail.slice(1) }), 'DN2026030200001');
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: '杭州文三路店菜鸟驿站' });
    expect(waiting).not.toHaveProperty('delivered_at');
  });

  it("stages the shop's warehouse steps as registered, Danniao's collection as accepted and its line's moves as in transit, with the trunk driver its sentence names", () => {
    // Synthetic rows in the layout of a live reply, newest first.
    const scans = [
      ['您的包裹已到达【样例操作场】', 'TMS_AC_IN', 'in_transit'], ['解封', 'TRUNK_SIGN', 'in_transit'],
      ['您的包裹正在发往分拨中心', 'TRUNK_DELIVERING', 'in_transit'], ['干线已揽收：干线司机【测试员】', 'TRUNK_ACCEPT', 'in_transit'],
      ['您的包裹已出【示例分拨】，正在发往【样例操作场】', 'TMS_AC_OUT', 'in_transit'], ['装车', 'DIS_VEHICLE', 'in_transit'],
      ['包裹已揽收完成', 'DANNIAO_ACCEPT', 'accepted'], ['包裹正在等待揽收', 'CONSIGN', 'registered'],
      ['包裹已出库', 'WMS_CONFIRMED', 'registered'], ['打包完成', 'WMS_PACKAGE', 'registered'], ['打印完成', 'WMS_PRINT', 'registered'],
      ['您的订单已入库', 'WMS_ACCEPT', 'registered'], ['您的订单预计2026-03-11 01:46:00前出库，请您耐心等待', 'FCS_SEND_STORE', 'registered'],
      ['商品已经下单', 'CREATE', 'registered'],
    ] as const;
    const result = parseDanniaoReply(withRow({ logisticsStatus: 'TRANSPORT', fullTraceDetail: scans.map(([desc, action], index) =>
      ({ desc, action, city: '', time: `2026-03-10 ${String(23 - index).padStart(2, '0')}:00:00` })) }), 'DN2026030200001');
    expect(result.events!.map(({ provider_code, stage }) => [provider_code, stage])).toEqual(scans.map(([, action, stage]) => [action, stage]));
    expect(result.events!.find((event) => event.provider_code === 'TRUNK_ACCEPT')!.description).toBe('干线已揽收：干线司机【测试员】');
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
  });

  it('reads a point the courier left the parcel at as ready for pickup there, in a text every reader has', () => {
    // A synthetic sentence in the layout of a live one.
    const desc = '您的快件已暂存至示例路店，【请凭取件码取件】，如有取件问题或找不到包裹问题，请联系快递员【测试员，13800000000】，更快解决';
    const result = parseDanniaoReply(withRow({ logisticsStatus: 'DELIVERING', fullTraceDetail: [
      { desc, action: 'INBOUND', city: '示例市', time: '2026-03-10 13:00:00' },
      { desc: '丹鸟速递快递员正在为您派送', action: 'TMS_DELIVERING', city: '示例市', time: '2026-03-10 12:00:00' }] }), 'DN2026030200001');
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map', pickup_point: '示例路店', courier_name: '测试员' });
    expect(scanTemplate('danniao', { providerCode: 'INBOUND', description: result.events![0]!.description!, stage: 'ready_for_pickup' }))
      .toEqual({ id: 'ready_for_pickup', language: 'zh' });
    // Left at the recipient's own door, which is no pickup point.
    for (const [place, point] of [['示例楼501室门口鞋柜', undefined], ['门口消防柜', undefined], ['示例小区门口快递柜', '示例小区门口快递柜']] as const)
      expect(parseDanniaoReply(withRow({ logisticsStatus: 'DELIVERING', fullTraceDetail: [{ desc: desc.replace('示例路店', place), action: 'INBOUND', city: '示例市', time: '2026-03-10 13:00:00' }] }), 'DN2026030200001').pickup_point, place).toBe(point);
    // The code stages the parcel whatever its sentence says.
    expect(statusMapAnswer({ carrier: 'danniao', providerCode: 'INBOUND', description: '示例' })).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
  });

  it("stages the courier's round as out for delivery and the delivery it signs for as delivered", () => {
    // Synthetic rows in the layout of a live reply, newest first.
    const scans = [['您的包裹已送达签收，签收地:家人/朋友', 'TMS_SIGN', 'delivered'],
      ['丹鸟速递快递员正在为您派送，物流问题无需找商家或平台', 'TMS_DELIVERING', 'out_for_delivery'],
      ['您的包裹已到达【样例站】', 'TMS_SITE_IN', 'in_transit']] as const;
    const result = parseDanniaoReply(withRow({ logisticsStatus: 'TRANSPORT', fullTraceDetail: scans.map(([desc, action], index) =>
      ({ desc, action, city: '样例市', time: `2026-03-10 ${String(23 - index).padStart(2, '0')}:00:00` })) }), 'DN2026030200001');
    expect(result.events!.map(({ provider_code, stage, stage_source }) => [provider_code, stage, stage_source]))
      .toEqual(scans.map(([, action, stage]) => [action, stage, 'carrier_map']));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-03-10T23:00:00+08:00', signed_by: '家人/朋友' });
    // Danniao can leave the action out; "to the door" is nobody.
    const signed = (desc: string, action?: string) => parseDanniaoReply(withRow({ logisticsStatus: 'SIGN',
      fullTraceDetail: [{ desc, city: '样例市', time: '2026-03-10 23:00:00', ...(action ? { action } : {}) }] }), 'DN2026030200001');
    expect(signed('您的包裹已送达签收，签收地:家人/朋友')).toMatchObject({ current_stage: 'delivered', signed_by: '家人/朋友' });
    expect(signed('您的包裹已送达签收，签收地:送货上门', 'TMS_SIGN')).not.toHaveProperty('signed_by');
  });

  it("reads an interception the customer asked for as an exception, though it is filed as the courier's round", () => {
    const scans = [{ desc: '应客户要求，包裹已发起拦截，正在全力拦截中', action: 'TMS_DELIVERING', time: '2026-03-11 14:00:00' },
      { desc: '快递员正为您派送', action: 'TMS_DELIVERING', time: '2026-03-10 09:00:00' }];
    expect(parseDanniaoReply(withRow({ logisticsStatus: 'DELIVERING', fullTraceDetail: scans }), 'DN2026030200001'))
      .toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ stage: 'exception', stage_source: 'carrier_map' }, { stage: 'out_for_delivery' }] });
  });

  it('reads a parcel sent back as asked as an exception on its way and returned once the sender signs', () => {
    // Synthetic rows in the layout of a live reply, newest first.
    const scans = [['包裹退回已签收，感谢您的支持', 'INVERSE_TMS_SIGNED', 'returned'],
      ['您的包裹已出【示例分拨】', 'INVERSE_AC_OUT', 'exception'], ['您的包裹在【示例分拨】开始分拣', 'INVERSE_AC_IN', 'exception'],
      ['您的包裹已出【样例站】，正在发往下一节点', 'TMS_SITE_OUT', 'exception'], ['包裹已按要求退回', 'TMS_CANCEL_SUCCESSED', 'exception'],
      ['快递员正为您派送', 'TMS_DELIVERING', 'out_for_delivery'], ['您的包裹已出【示例公司】，正在发往下一节点', 'TMS_SITE_OUT', 'in_transit'],
      ['包裹已装车', 'ENTRUCKING', 'in_transit'], ['您的包裹已由物流公司揽收', 'TMS_ACCEPT', 'accepted']] as const;
    const reply = (from: number) => parseDanniaoReply(withRow({ logisticsStatus: 'REVERSE_RETURN', fullTraceDetail: scans.slice(from).map(([desc, action], index) =>
      ({ desc, action, city: '样例市', time: `2026-03-10 ${String(23 - index).padStart(2, '0')}:00:00` })) }), 'DN2026030200001');
    expect(reply(0).events!.map(({ provider_code, stage }) => [provider_code, stage])).toEqual(scans.map(([, action, stage]) => [action, stage]));
    expect(reply(0).events!.map((event) => event.provider_leg)).toEqual([...Array(5).fill('return'), ...Array(4).fill(undefined)]);
    expect(reply(0)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(reply(1)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads both unknown answers as not found, an empty list as no history and another answer as inconclusive', () => {
    expect(() => parseDanniaoReply(missing, '621999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDanniaoReply(wrong, 'DNZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDanniaoReply(withRow({ fullTraceDetail: [] }), 'DN2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseDanniaoReply(withRow({ fullTraceDetail: null }), 'DN2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of [JSON.stringify({ code: '5000', msg: '系统繁忙', data: null }), withRow({ success: false, errorCode: 'systemError', errorMsg: '系统繁忙' }),
      withRow({ mailNo: 'DN2026030200002' })]) {
      expect(() => parseDanniaoReply(body, 'DN2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: '2000', data: {} }), withRow({ success: 'yes' }), withRow({ fullTraceDetail: {} }),
      withRow({ fullTraceDetail: ['x'] }), withRow({ fullTraceDetail: [{ desc: '快件已揽收', time: '14/03/2026 10:32' }] }),
      withRow({ fullTraceDetail: [{ desc: '快件已揽收', time: '2026-02-30 10:32:00' }] })]) {
      expect(() => parseDanniaoReply(body, 'DN2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number alone as the home page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '621 9999 9999 9999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('621999999999999')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?mailNoList=621999999999999`);
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('DN2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['DN2026&mailNoList=1', 'ABCDEFGHIJ', 'DN1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'DN2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'DN2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
