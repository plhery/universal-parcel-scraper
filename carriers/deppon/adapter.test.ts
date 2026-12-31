import { createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { adapter, DEPPON_TRACKING_API, DepponTracker, normalizeDepponNumber, parseDeppon } from './adapter.js';
import { depponPuzzleOffset } from './challenge.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { scanTemplate } from '../../core/status/templates.js';
import { depponStage, statusMap } from './status.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';

const NUMBER = '0000000001';
const KEY = 'synthetic-key-01';
const TOKEN = '00000000-0000-4000-8000-000000000001';
const shipment = () => ({ status: 'success', result: { billNo: NUMBER, receiverName: 'Jane Example', receiverAddress: '示例市示例路1号', tracks: [
  { operateTime: '2026-03-12 15:30:00', opreateType: 'SIGNED', contentNoLinkLabel: '已签收，签收人：示例前台' },
  { operateTime: '2026-03-12 09:20:00', opreateType: 'SENT_SCAN', contentNoLinkLabel: '正在派送 联系电话：13900000000' },
  { operateTime: '2026-03-11 18:00:00', opreateType: 'ARRIVAL', contentNoLinkLabel: '到达转运中心' },
] } });
const opened = () => ({ code: '0000', result: { secretKey: KEY, token: TOKEN, originalImageBase64: 'QUJD', jigsawImageBase64: 'QUJD' } });
const decode = (encoded: string) => {
  const decipher = createDecipheriv('aes-128-ecb', Buffer.from(KEY), null);
  return Buffer.concat([decipher.update(encoded, 'base64'), decipher.final()]).toString();
};

describe('Deppon history', () => {
  it('binds the whole waybill, keeps local clocks and codes, the recipient, who signed and the phone of the round', () => {
    const result = parseDeppon(shipment(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-03-12T15:30:00' });
    expect(result.events?.map(event => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-03-12T15:30:00', 'SIGNED', 'delivered'], ['2026-03-12T09:20:00', 'SENT_SCAN', 'out_for_delivery'],
      ['2026-03-11T18:00:00', 'ARRIVAL', 'in_transit'],
    ]);
    expect(result.events?.map(event => event.description)).toEqual(['已签收，签收人：示例前台', '正在派送 联系电话：13900000000', '到达转运中心']);
    expect(result).toMatchObject({ signed_by: '示例前台', receiver_name: 'Jane Example', receiver_address: '示例市示例路1号' });
    expect(viewerText(result)).not.toMatch(/示例前台|Jane Example|示例路1号/);
    const wrong = shipment(); wrong.result.billNo += '0';
    expect(() => parseDeppon(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads who signed and the recipient from the sentences', () => {
    const scan = (opreateType: string, contentNoLinkLabel: string) => {
      const value = shipment(); value.result.tracks = [{ operateTime: '2026-03-12 15:30:00', opreateType, contentNoLinkLabel }];
      return parseDeppon({ ...value, result: { ...value.result, receiverName: null, receiverAddress: { city: '示例市' } } }, NUMBER);
    };
    expect(scan('SIGNED', '正常签收，此件已由本人签收，感谢使用')).toMatchObject({ signed_by: '本人' });
    const door = scan('SIGNED', '正常签收，经收货人同意，此件放置在家门口');
    expect(door).toMatchObject({ current_stage: 'delivered', last_status_text: '正常签收，经收货人同意，此件放置在家门口' });
    for (const field of ['signed_by', 'receiver_name', 'receiver_address']) expect(door).not.toHaveProperty(field);
    expect(door).toMatchObject({ delivery_note: '家门口' });
    expect(viewerText(door)).not.toContain('家门口');
    // The mark of the signature after the place, and a place off Deppon's list, which it calls another.
    for (const [place, note] of [['家门口签收', '家门口'], ['其他签收(示例仓库)', '示例仓库'], ['其他签收(示例仓库签收)', '示例仓库'], ['其他签收', undefined]] as const) {
      const left = scan('SIGNED', `正常签收，经收货人同意，此件放置在${place}，如有疑问可优先联系小哥`);
      expect(left.delivery_note, place).toBe(note);
      if (note) expect(viewerText(left)).not.toContain(note);
    }
    expect(scan('SIGNED', '已签收，签收人：已签收')).not.toHaveProperty('signed_by');
    // A scan without a known code is staged by its words, not by the people it names.
    const failed = scan('NEW_TYPE', '新状态，收件人：Jane Example，联系电话：13900000000');
    expect(failed).toMatchObject({ status: 'unknown', receiver_name: 'Jane Example', last_status_text: '新状态，收件人：Jane Example，联系电话：13900000000' });
    expect(failed).not.toHaveProperty('signed_by');
  });

  it('names the station that holds the parcel, and keeps it once collected', () => {
    const value = shipment();
    const waits = { operateTime: '2026-03-12 12:00:00', opreateType: 'STA_INBOUND', contentNoLinkLabel: '快件已暂存至示例路店示例驿站，如有疑问请联系13000000002，部门联系电话：13000000003' };
    const read = (...newest: typeof waits[]) => { value.result.tracks = [...newest, ...shipment().result.tracks.slice(1)]; return parseDeppon(value, NUMBER); };
    expect(read(waits)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例路店示例驿站' });
    const collected = { operateTime: '2026-03-12 18:00:00', opreateType: 'STA_SIGN', contentNoLinkLabel: '已取件，签收人凭取货码取件，部门联系电话：13000000003' };
    expect(read(collected, waits)).toMatchObject({ current_stage: 'delivered', pickup_point: '示例路店示例驿站' });
    // Put down at the recipient's own door.
    expect(read({ ...waits, contentNoLinkLabel: '快件已暂存至示例小区3栋501室门口鞋柜，如有疑问请联系13000000002' })).not.toHaveProperty('pickup_point');
    // Taken out again, it is delivered at the door.
    const round = { ...waits, operateTime: '2026-03-12 14:00:00', opreateType: 'SENT_SCAN', contentNoLinkLabel: '正在派送 联系电话：13900000000' };
    expect(read({ ...collected, opreateType: 'SIGNED', contentNoLinkLabel: '正常签收，此件已由本人签收' }, round, waits)).not.toHaveProperty('pickup_point');
  });

  it('names the courier and their phone from the sentences of a round, and not the branch or a phone alone', () => {
    const read = (...sentences: string[]) => {
      const value = shipment();
      value.result.tracks = sentences.map((contentNoLinkLabel, index) => ({ operateTime: `2026-03-12 1${9 - index}:30:00`, opreateType: 'SENT_SCAN', contentNoLinkLabel }));
      return parseDeppon(value, NUMBER);
    };
    const BRANCH = '也可联系网点（电话：13000000002）或网点负责人（电话:13000000003）';
    for (const [sentence, courier_phone] of [
      [`快件交给示例员（电话:16600000001），稍后为您派送，166号段为德邦快递员专属号码，请放心接听。${BRANCH}`, '16600000001'],
      ['快递员000000+示例员已电话联系收货人确认派送事宜，如有其他需求可呼叫快递员（电话:16600000001）。', '16600000001'],
      ['准备派送，快递小哥正在网点理货装车，准备派件，派件员：示例员，电话：16600000001', '16600000001'],
      ['您的快件正在派送中，请您准备签收（快递员：示例员，联系电话：+8616600000001，营业部电话：13000000002）。', '+8616600000001'],
      ['收方客户拒收：示例原因,快递员:示例员,电话:16600000001', '16600000001'],
    ] as const) {
      // An older round had another courier.
      const result = read(sentence, '准备派件，派件员：另一员，电话：16600000009');
      expect(result, sentence).toMatchObject({ courier_name: '示例员', courier_phone });
      expect(viewerText(result), sentence).not.toMatch(/示例员|16600000001/);
    }
    const unphoned = read('准备派件，派件员：示例员，电话：');
    expect(unphoned).toMatchObject({ courier_name: '示例员' });
    expect(unphoned).not.toHaveProperty('courier_phone');
    for (const sentence of ['正在派送 联系电话：13900000000', `请放心接听。${BRANCH}`, '可联系快递员将包裹放置指定地点']) {
      expect(read(sentence), sentence).not.toHaveProperty('courier_name');
      expect(read(sentence), sentence).not.toHaveProperty('courier_phone');
    }
  });

  it('gives the site or the town of a scan, and the carrier that goes on under its own waybill', () => {
    const waybill = 'JDV000000000012';
    const value = shipment(); value.result.tracks = [
      { operateTime: '2026-03-13 11:38:00', opreateType: 'SENT_SCAN', contentNoLinkLabel: `您的快件正在派送中，请您准备签收。承运物流单号:${waybill}`, orgName: '中国香港' },
      { operateTime: '2026-03-12 04:48:00', opreateType: 'LDP', contentNoLinkLabel: '快递已外发', orgName: 'M-深圳-JD香港2' },
      { operateTime: '2026-03-12 02:58:00', opreateType: 'ARRIVAL', contentNoLinkLabel: '到达惠州转运场', orgName: '惠州转运场' },
      { operateTime: '2026-03-12 00:00:00', opreateType: 'TRANSPORT', contentNoLinkLabel: '快件途经河源市' },
    ] as typeof value.result.tracks;
    const result = parseDeppon(value, NUMBER);
    expect(result.events?.map(event => event.location)).toEqual(['中国香港', undefined, '惠州转运场', '河源市']);
    expect(result).toMatchObject({ delivery_carrier: 'jd-logistics', delivery_tracking_number: waybill });
    // Deppon's letter in brackets before the site's name is no part of it.
    Object.assign(value.result.tracks[2]!, { orgName: '【H】惠州转运场' });
    expect(parseDeppon(value, NUMBER).events?.[2]?.location).toBe('惠州转运场');
    // A reference no carrier's rules claim names nobody.
    value.result.tracks[0]!.contentNoLinkLabel = '您的快件正在派送中。承运物流单号:000000000012';
    expect(parseDeppon(value, NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('stages the order, the sort before the next site, a city passed and the round by their operation types', () => {
    const value = shipment(); value.result.tracks = [
      { operateTime: '2026-03-12 08:10:00', opreateType: 'ADVANCE_DELIVERY', contentNoLinkLabel: '准备派送，快递小哥正在网点理货装车，准备派件' },
      { operateTime: '2026-03-11 22:00:00', opreateType: 'TRANSPORT', contentNoLinkLabel: '快件途经示例市' },
      { operateTime: '2026-03-11 18:00:00', opreateType: 'LOAD_SCAN', contentNoLinkLabel: '快件在示例转运场完成分拣，准备发往下一部门' },
      { operateTime: '2026-03-11 09:00:00', opreateType: 'SHOUTCAR', contentNoLinkLabel: '下单成功，下单时间：2026-03-11 09:00:00' },
    ];
    expect(parseDeppon(value, NUMBER).events?.map(event => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'registered']);
  });

  it("reads the courier's call to the recipient on the round as out for delivery, and a hub's stock clearing holding the parcel as transit", () => {
    const value = shipment(); value.result.tracks = [
      { operateTime: '2026-03-12 15:00:00', opreateType: 'SIGNED', contentNoLinkLabel: '已签收' },
      { operateTime: '2026-03-12 14:40:00', opreateType: 'ADVANCE_NOTICE', contentNoLinkLabel: '快递员示例已电话联系收货人确认派送事宜，如有其他需求可呼叫快递员（电话:）。' },
      { operateTime: '2026-03-12 14:30:00', opreateType: 'SENT_SCAN', contentNoLinkLabel: '快件交给示例（电话:），今日将为您派送' },
      { operateTime: '2026-03-11 21:00:00', opreateType: 'LOAD_SCAN', contentNoLinkLabel: '快件在示例转运场完成分拣，准备发往下一部门' },
      { operateTime: '2026-03-11 13:00:00', opreateType: 'CLEAR', contentNoLinkLabel: '示例转运场清仓滞留中' },
      { operateTime: '2026-03-11 10:00:00', opreateType: 'ARRIVAL', contentNoLinkLabel: '到达示例转运场' },
    ];
    const result = parseDeppon(value, NUMBER);
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['SIGNED', 'delivered', 'carrier_map'], ['ADVANCE_NOTICE', 'out_for_delivery', 'carrier_map'], ['SENT_SCAN', 'out_for_delivery', 'carrier_map'],
      ['LOAD_SCAN', 'in_transit', 'carrier_map'], ['CLEAR', 'in_transit', 'carrier_map'], ['ARRIVAL', 'in_transit', 'carrier_map'],
    ]);
    // The phone's label without a number is left out, and the words still say the same.
    expect(result.events?.slice(1, 3).map(event => event.description)).toEqual([
      '快递员示例已电话联系收货人确认派送事宜，如有其他需求可呼叫快递员。', '快件交给示例，今日将为您派送']);
    for (const { provider_code, description, stage } of result.events!) expect(statusMap.stage(provider_code!, description!)).toBe(stage);
    value.result.tracks = value.result.tracks.slice(1);
    expect(parseDeppon(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(statusMap.stage('ADVANCE_NOTICE', '快递员…已电话联系收货人确认派送事宜')).toBe('out_for_delivery');
    expect(statusMap.stage('CLEAR', '示例转运场清仓滞留中')).toBe('in_transit');
  });

  it('leaves out a phone\'s label without a number, and keeps a phone', () => {
    const value = shipment();
    const shown = (contentNoLinkLabel: string) => {
      value.result.tracks = [{ operateTime: '2026-03-12 14:00:00', opreateType: 'ADVANCE_DELIVERY', contentNoLinkLabel }];
      return parseDeppon(value, NUMBER).events![0]!.description;
    };
    expect(shown('准备派送，快递小哥正在网点理货装车，准备派件，派件员：示例，电话：')).toBe('准备派送，快递小哥正在网点理货装车，准备派件，派件员：示例');
    expect(shown('到达示例经营分部，部门电话：，部门地址：示例路1号')).toBe('到达示例经营分部，部门地址：示例路1号');
    for (const whole of ['派件员：示例，电话：13900000000', '快件交给示例（电话:13900000000），今日将为您派送', '如有疑问可联系派送部门电话']) expect(shown(whole)).toBe(whole);
  });

  it("reads the cross-border line's rows by their state label, so its receipt of a parcel on the way is not a pickup", () => {
    const value = shipment(); value.result.tracks = [
      { operateTime: '2026-03-13 09:07:30', opreateType: 'CROSSBORDERDELIVER', contentNoLinkLabel: '国内运输中,【Package Picked Up 收到货物】Package Picked Up 收到货物' },
      { operateTime: '2026-03-12 18:00:00', opreateType: 'ARRIVAL', contentNoLinkLabel: '到达示例转运场' },
      { operateTime: '2026-03-11 10:00:04', opreateType: 'CROSSBORDERDELIVER', contentNoLinkLabel: '运输中,【' },
      { operateTime: '2026-03-11 09:00:00', opreateType: 'GOT', contentNoLinkLabel: '您的订单已被收件员揽收' },
    ];
    const result = parseDeppon(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.map(event => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['accepted', 'carrier_map'],
    ]);
    // Another label under the code is read by its words, not staged by the code.
    expect(depponStage('CROSSBORDERDELIVER', '已签收,【Delivered】')).toEqual(expect.objectContaining({ stage: 'delivered' }));
    expect(statusMap.stage('CROSSBORDERDELIVER', '运输中,【')).toBe('in_transit');
    expect(statusMap.stage('CROSSBORDERDELIVER', '已签收,【Delivered】')).toBeUndefined();
  });

  it('reads the hand-over to the day\'s courier as out for delivery, and the import release and a rescheduled round as on the way', () => {
    expect(statusMap.stage('MANAGER_ASSIGN', '快件交给示例（电话:），今日将为您派送')).toBe('out_for_delivery');
    // The cross-border line's partner abroad: its round, and the one that ended without a delivery.
    expect(statusMap.stage('LDP_TRACK_DELIVER', '派送,【Parcel is out for delivery 外出派送】Parcel is out for delivery 外出派送')).toBe('out_for_delivery');
    expect(statusMap.stage('LDP_TRACK_DELIVER', '派送,【Delivery attempt was unsuccessful 派送失败】Delivery attempt was unsuccessful 派送失败')).toBe('failed_attempt');
    expect(statusMap.stage('ERROR', '已与客户预约，更改收派时间：03月16日(周一) 【09:00~12:00】,快递员:示例')).toBe('in_transit');
    // No attempt at the door either: the recipient will say when to deliver.
    expect(statusMap.stage('ERROR', '等客户通知送货,快递员:示例')).toBe('in_transit');
    expect(statusMap.stage('ERROR', '客户地址周末或节假日停止办公/营业,快递员:示例')).toBe('failed_attempt');
    expect(statusMap.stage('ERROR', '派送异常')).toBeUndefined();
    expect(statusMap.stage('IMPORT_CLEARANCE', '进口清关放行,【Cleared , in transit to sorting centre 清关完成，转运中】')).toBe('in_transit');
    expect(statusMap.stage('IMPORT_CLEARANCE', '进口清关中')).toBe('customs');
    expect(statusMap.stage('CROSSBORDERDELIVER', '目的区域运输中,【Parcel has been picked up by our logistics partner】')).toBe('in_transit');
    expect(statusMap.stage('CROSSBORDERDELIVER', '目的地运输中,【Arrived at the local facility】Arrived at the local facility')).toBe('in_transit');
  });

  it('reads a cancelled order, a refusal, a return under a new waybill, and keeps the last stage under a scan it does not know', () => {
    const track = (operateTime: string, opreateType: string, contentNoLinkLabel: string) => ({ operateTime, opreateType, contentNoLinkLabel });
    const read = (...tracks: ReturnType<typeof track>[]) => { const value = shipment(); value.result.tracks = tracks; return parseDeppon(value, NUMBER); };
    const estimate = track('2026-03-14 18:00:00', 'ESTIMATED_SIGNED', '预计03月14日18:00前送达');
    const arrival = track('2026-03-11 18:00:00', 'ARRIVAL', '到达转运中心');
    expect(read(estimate, track('2026-03-11 09:00:00', 'ORDER_CANCEL', '您的订单已取消'), track('2026-03-10 09:00:00', 'SHOUTCAR', '下单成功')))
      .toMatchObject({ current_stage: 'exception', expected_delivery: null });
    expect(read(track('2026-03-12 09:00:00', 'ERROR', '收方客户拒收：其他,快递员:示例'), arrival)).toMatchObject({ current_stage: 'exception' });
    const refused = [track('2026-03-12 09:00:00', 'FAILED', '客户拒签，货物退回中'), track('2026-03-12 09:00:00', 'OPERATETRACK', '此单转寄最新网点中，请耐心等待'), arrival];
    expect(read(...refused)).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
    // The scans after it are the way back, the round to the sender included, and the sender's signature ends it.
    const back = [track('2026-03-14 09:00:00', 'SENT_SCAN', '快件交给示例，今日将为您派送'), track('2026-03-12 20:00:00', 'DEPARTURE', '离开示例经营分部，下一部门示例转运场'), ...refused]
      .map((row, index) => ({ ...row, orgName: index ? '示例经营分部' : '样本经营分部' }));
    expect(read(estimate, ...back)).toMatchObject({ current_stage: 'exception', expected_delivery: null });
    expect(withReturnStates(read(...back)).events!.map(({ stage, return_state }) => [stage, return_state]))
      .toEqual([['exception', 'under_way'], ['exception', 'under_way'], ['exception', 'under_way'], ['in_transit', undefined], ['in_transit', undefined]]);
    const signature = '正常签收，此件已由本人签收，如有疑问可优先联系小哥';
    const returned = read(track('2026-03-14 10:00:00', 'BACK_SIGNED', signature), ...back);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(returned).not.toHaveProperty('signed_by');
    const text = (providerCode: string, stage: string) => scanTemplate('deppon', { providerCode, description: signature, stage })?.id;
    expect([text('BACK_SIGNED', 'returned'), text('SIGNED', 'delivered'), text('', 'delivered')])
      .toEqual(['returned_to_sender', 'delivered_to_recipient', 'delivered_to_recipient']);
    // A recipient's signature, under its own type, and a round from the same branch are deliveries after all.
    const taken = read(track('2026-03-14 10:00:00', 'SIGNED', signature), ...back);
    expect(taken).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: '本人' });
    expect(taken.events![1]).toMatchObject({ provider_code: 'SENT_SCAN', stage: 'out_for_delivery' });
    expect(statusMap.startsReturn!(null, '客户拒签，货物退回中')).toBe(true);
    expect(statusMap.startsReturn!('ERROR', '收方客户拒收：其他')).toBe(false);
    expect(read(track('2026-03-12 09:00:00', 'ERROR', '暂未联系上客户（电话无人接听）,快递员:示例'), arrival)).toMatchObject({ current_stage: 'failed_attempt' });
    const renumbered = read(track('2026-03-13 09:00:00', 'OPERATETRACK', '此单换新单号退回新网点中，请耐心等待。新单号为：DPK000000000002'),
      track('2026-03-12 09:00:00', 'SIGNED', '正常签收'), arrival);
    expect(renumbered).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(withReturnStates(renumbered).events![0]).toMatchObject({ return_state: 'under_way' });
    expect(read(track('2026-03-12 09:00:00', 'NEW_TYPE', '新状态'), arrival)).toMatchObject({ current_stage: 'in_transit', last_status_text: '新状态' });
    // The automatic call about a coming delivery moves nothing, whether it got through or not.
    const call = '通知客户,电话通知_通知失败';
    expect(read(track('2026-03-12 09:30:00', 'NOTIFY_PRE', call), track('2026-03-12 09:00:00', 'SENT_SCAN', '快件交给示例，今日将为您派送'), arrival))
      .toMatchObject({ current_stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'deppon', providerCode: 'NOTIFY_PRE', description: call }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
  });

  it('dates the delivery by its scan, when the scan is an instant', () => {
    const value = shipment(); const { tracks } = value.result as { tracks: Record<string, unknown>[] };
    expect(parseDeppon(value, NUMBER)).not.toHaveProperty('delivered_at');
    Object.assign(tracks[0]!, { operateTime: Date.UTC(2026, 2, 12, 7, 30) });
    expect(parseDeppon(value, NUMBER)).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-03-12T07:30:00Z' });
    tracks.shift(); tracks[0]!.operateTime = Date.UTC(2026, 2, 12, 1, 20);
    expect(parseDeppon(value, NUMBER)).not.toHaveProperty('delivered_at');
  });

  it("reads the tracker's delivery forecast as the parcel's estimate, not a scan", () => {
    const estimate = { operateTime: '2026-03-14 18:00:00', opreateType: 'ESTIMATED_SIGNED', contentNoLinkLabel: '预计03月14日18:00前送达' };
    const value = shipment(); value.result.tracks = [estimate, { operateTime: '2026-03-11 18:00:00', opreateType: 'ARRIVAL', contentNoLinkLabel: '到达转运中心' }];
    const result = parseDeppon(value, NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-03-11T18:00:00', expected_delivery: '2026-03-14' });
    expect(result.events?.map(event => event.provider_code)).toEqual(['ARRIVAL']);
    // It stands through its own day, and no longer once a later day's scan is made or a station holds the parcel.
    const expected = (operateTime: string, opreateType: string, contentNoLinkLabel: string) => {
      value.result.tracks = [estimate, { operateTime, opreateType, contentNoLinkLabel }];
      return parseDeppon(value, NUMBER).expected_delivery;
    };
    expect(expected('2026-03-14 21:00:00', 'ARRIVAL', '到达转运中心')).toBe('2026-03-14');
    expect(expected('2026-03-15 07:00:00', 'ARRIVAL', '到达转运中心')).toBeNull();
    expect(expected('2026-03-13 12:00:00', 'STA_INBOUND', '快件已暂存至示例驿站，如有疑问请联系13000000002')).toBeNull();
    const delivered = shipment(); delivered.result.tracks.unshift(estimate);
    expect(parseDeppon(delivered, NUMBER)).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
    value.result.tracks = [estimate];
    expect(() => parseDeppon(value, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('does not inherit a transit stage from the website default icon', () => {
    const value = shipment(); value.result.tracks = [{ operateTime: '2026-03-12 15:30:00', opreateType: 'NEW_TYPE', contentNoLinkLabel: '新状态' }];
    const result = parseDeppon(value, NUMBER);
    expect(result.status).toBe('unknown'); expect(result.events?.[0]?.stage).toBeUndefined();
  });

  it('keeps missing parcels, verification refusals, limits and malformed data distinct', () => {
    expect(() => parseDeppon({ status: 'fail', result: null, message: '运单轨迹不存在，请检查运单号是否正确' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDeppon({ status: 'fail', result: null, message: '验证码错误' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseDeppon({ status: 'fail', result: null, message: '您的操作过于频繁，请稍后重试' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseDeppon({}, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const invalid = shipment(); invalid.result.tracks[0]!.operateTime = '2026-02-31 15:30:00';
    expect(() => parseDeppon(invalid, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Deppon verification exchange', () => {
  it('requires accepted verification, then binds the tracking request to its single-use token and one waybill', async () => {
    const initial = Response.json(opened(), { headers: { 'Set-Cookie': 'SESSION=synthetic; Path=/' } });
    Object.defineProperty(initial, 'url', { value: 'https://www.deppon.com/gwapi/messageService/eco/message/captcha/getCaptchaAction' });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(Response.json({ code: '0000' })).mockResolvedValueOnce(Response.json(shipment()));
    const solveCaptcha = vi.fn().mockResolvedValue(171);
    await expect(new DepponTracker({ fetcher, solveCaptcha, userAgent: 'TestHost/1' }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    const verify = JSON.parse(String(fetcher.mock.calls[1]![1]?.body));
    expect(decode(verify.pointJson)).toBe('{"x":171,"y":5}'); expect(verify.token).toBe(TOKEN);
    const [url, init] = fetcher.mock.calls[2]!;
    const request = JSON.parse(String(init?.body));
    expect(String(url)).toBe(DEPPON_TRACKING_API); expect(request.waybillNumber).toBe(NUMBER);
    expect(decode(request.code)).toBe(`${TOKEN}---{"x":171,"y":5}`); expect(request.value).toBe(request.code);
    expect(new Headers(init?.headers).get('Cookie')).toContain('SESSION=synthetic');
    for (const [, request] of fetcher.mock.calls) { expect(request?.signal).toBeInstanceOf(AbortSignal); expect(new Headers(request?.headers).get('User-Agent')).toBe('TestHost/1'); }
  });

  it('asks for a fresh puzzle after a weak solution or refused verification, three puzzles at most, without asking for history', async () => {
    for (const offset of [null, 171]) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith('getCaptchaAction')
        ? Response.json(opened()) : Response.json({ code: '0011', message: '验证失败' }));
      await expect(new DepponTracker({ fetcher, solveCaptcha: async () => offset }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
      expect(fetcher).toHaveBeenCalledTimes(offset === null ? 3 : 6);
      expect(fetcher.mock.calls.some(([url]) => String(url) === DEPPON_TRACKING_API)).toBe(false);
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(opened())).mockResolvedValueOnce(Response.json(opened()))
      .mockResolvedValueOnce(Response.json({ code: '0000' })).mockResolvedValueOnce(Response.json(shipment()));
    const solveCaptcha = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(171);
    await expect(new DepponTracker({ fetcher, solveCaptcha }).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('stops at a rate limit on the verification without a fresh puzzle', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(opened()))
      .mockResolvedValueOnce(Response.json({ code: '0011', message: '您的操作过于频繁，请稍后重试' }));
    await expect(new DepponTracker({ fetcher, solveCaptcha: async () => 171 }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('strips single-use material from rejected transport diagnostics and rejects blocked HTML', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(opened()))
      .mockResolvedValueOnce(new Response('PRIVATE verification state', { status: 429, headers: { 'Retry-After': '60' } }));
    try { await new DepponTracker({ fetcher, solveCaptcha: async () => 171 }).fetch(NUMBER); throw new Error('Expected refusal'); }
    catch (error) { expect(error).toMatchObject({ kind: 'rate_limited', retryAfterMs: 60_000, diagnostics: undefined }); expect(JSON.stringify(error)).not.toContain('PRIVATE'); }
    fetcher.mockReset().mockResolvedValueOnce(new Response('<html>Blocked</html>'));
    await expect(new DepponTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    fetcher.mockReset().mockResolvedValueOnce(new Response('<html><title>访问被拦截！</title></html>', { status: 418 }));
    await expect(new DepponTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', message: expect.stringContaining('firewall') });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps solving out of cheap recognition and validates before making a request', () => {
    const made = adapter({ trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    expect(made.recognize).toBeUndefined(); expect(made.recognizeWithBrowser).toBeUndefined();
    expect(normalizeDepponNumber(' dpk 000000000001 ')).toBe('DPK000000000001');
    expect(() => normalizeDepponNumber('1234567')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
});

describe('Deppon puzzle matching', () => {
  function puzzle(duplicate = false) {
    const width = 310, height = 155, pieceWidth = 47;
    const background = { width, height, data: new Uint8Array(width * height * 4) };
    const piece = { width: pieceWidth, height, data: new Uint8Array(pieceWidth * height * 4) };
    let seed = 123;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; };
    for (let i = 0; i < background.data.length; i += 4) { for (let c = 0; c < 3; c++) background.data[i + c] = random(); background.data[i + 3] = 255; }
    for (let y = 60; y < 100; y++) for (let x = 4; x < 43; x++) {
      const target = (y * width + 171 + x) * 4, source = (y * pieceWidth + x) * 4;
      for (let c = 0; c < 3; c++) { const color = random(); piece.data[source + c] = color; background.data[target + c] = Math.round(color * .65 + 5);
        if (duplicate) background.data[(y * width + 65 + x) * 4 + c] = background.data[target + c]!; }
      piece.data[source + 3] = 255;
    }
    return { background, piece };
  }
  it('finds a darkened texture match in native pixels and rejects competing slots', () => {
    const good = puzzle(); expect(depponPuzzleOffset(good.background, good.piece)).toBe(171);
    const ambiguous = puzzle(true); expect(depponPuzzleOffset(ambiguous.background, ambiguous.piece)).toBeNull();
    expect(depponPuzzleOffset({ ...good.background, width: 311 }, good.piece)).toBeNull();
    expect(depponPuzzleOffset(good.background, { ...good.piece, data: new Uint8Array(good.piece.data.length) })).toBeNull();
  });
});
