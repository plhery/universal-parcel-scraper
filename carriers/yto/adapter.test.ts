import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { relayedWordingStage, statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, YtoTracker } from './adapter.js';
import { normalizeYtoNumber, parseYto } from './parser.js';
import { ytoScan } from './status.js';
import { withoutYtoContacts, ytoRelayedWording } from './wording.js';

const NUMBER = 'YT0000000000001';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));

describe('YTO domestic parser', () => {
  it('returns identity-bound scans in China time with who took the parcel, where it waited and the courier of the round', () => {
    const result = normalizeCarrierResult(parseYto(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', timezone: 'Asia/Shanghai',
      last_update: '2026-01-03T18:00:00+08:00', delivered_at: '2026-01-03T18:00:00+08:00' });
    expect(result.events).toHaveLength(6);
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', provider_code: '745', location: 'Example destination depot' });
    expect(result).toMatchObject({ signed_by: 'Example recipient', pickup_point: 'Synthetic address', last_status_text: 'Delivered' });
    expect(result).toMatchObject({ courier_name: 'Private synthetic courier', courier_phone: '13000000000' });
    expect(viewerText(result)).not.toMatch(/synthetic courier|13000000000/);
    expect(result.events?.[2]).toMatchObject({ description: 'Out for delivery (Private synthetic courier, 13000000000)',
      original_description: '快递员 Private synthetic courier 正在派件 13000000000' });
    expect(result.events?.map(event => event.original_description)).toEqual(fixture()[0].waybillProcessInfo.map((scan: { description: string }) => scan.description));
    expect(JSON.stringify(result)).not.toMatch(/signPic|weight|opEmpName/);
  });

  it.each(['wrong', 'echo-only', 'duplicate', 'mixed-row'])('rejects %s identity evidence', mode => {
    const value = fixture();
    if (mode === 'wrong') value[0].waybillNo = 'YT9999999999999';
    if (mode === 'echo-only') { value[0].requested = NUMBER; delete value[0].waybillNo; }
    if (mode === 'duplicate') value.push(value[0]);
    if (mode === 'mixed-row') value[0].waybillProcessInfo[0].waybillNo = 'YT9999999999999';
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("marks the two newest scans a visitor gets as part of a longer history, and no other answer", () => {
    const first = (count: number) => {
      const value = fixture();
      value[0].waybillProcessInfo = value[0].waybillProcessInfo.slice(0, count);
      return parseYto(value, NUMBER);
    };
    expect(first(2)).toMatchObject({ history_truncated: true, events: [{ stage: 'delivered' }, { stage: 'ready_for_pickup' }] });
    for (const count of [1, 3, 6]) expect(first(count)).not.toHaveProperty('history_truncated');
  });

  it('keeps empty or archived replies indeterminate rather than inventing absence', () => {
    for (const value of [[], [{ waybillNo: NUMBER }], [{ waybillNo: NUMBER, waybillProcessInfo: [] }]]) {
      expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // The number echoed without scans, as for a waybill not scanned yet, is no history.
    for (const value of [[{ waybillNo: NUMBER, personalOrder: false, signPic: false }], [{ waybillNo: NUMBER, waybillProcessInfo: [] }]]) {
      expect(() => parseYto(value, NUMBER)).toThrow(NoHistoryError);
    }
    expect(() => parseYto([], NUMBER)).not.toThrow(NoHistoryError);
    for (const value of [null, {}, [{ waybillNo: NUMBER, waybillProcessInfo: {} }]]) {
      expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('retains return dispatch through subsequent movement, pickup and signature scans', () => {
    const value = fixture();
    value[0].waybillProcessInfo.splice(4, 0, { ...value[0].waybillProcessInfo[4],
      opCode: '835', opName: '退回件扫描', opTime: '2026-01-02 19:00:00', ioTypeName: '退回一次' });
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.slice(0, 5).map(event => event.stage)).toEqual(['returned', 'exception', 'exception', 'exception', 'exception']);
    expect(result.events?.slice(0, 5).every(event => event.provider_leg === 'return')).toBe(true);
    expect(result.events?.slice(5).every(event => event.provider_leg === undefined)).toBe(true);
  });

  it('keeps return transit open until confirmed sender delivery', () => {
    const value = fixture();
    value[0].waybillProcessInfo.splice(4, 0, { ...value[0].waybillProcessInfo[4],
      opCode: '835', opName: '退回件扫描', opTime: '2026-01-02 19:00:00' });
    for (let step = 0; step < 3; step++) {
      value[0].waybillProcessInfo.shift();
      const back = parseYto(value, NUMBER);
      expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
      expect(back.events![0]).toMatchObject({ provider_leg: 'return' });
      expect(back).not.toHaveProperty('pickup_point');
    }
    value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return to the sender started' });
  });

  it('names the courier of a round and the point as its sentences word them, without the hotline', () => {
    const hotline = '【物流问题请致电（专属热线:95000）更快解决】';
    const value = fixture();
    const [signed, stored, round] = value[0].waybillProcessInfo;
    round.description = `您的快件正在派送，派件员: 示例（13000000000）${hotline}`;
    stored.description = `您的快件已存放至【Example驿站】，请您及时取件${hotline}`;
    signed.description = `您的快件已签收，签收人: 示例。${hotline}`;
    const result = normalizeCarrierResult(parseYto(value, NUMBER));
    expect(result).toMatchObject({ signed_by: '示例', pickup_point: 'Example驿站' });
    expect(result.events?.slice(0, 3).map(event => [event.description, event.original_description])).toEqual([
      ['Delivered', '您的快件已签收，签收人: 示例。'],
      ['In a parcel locker or pickup station', '您的快件已存放至【Example驿站】，请您及时取件'],
      ['Out for delivery (示例, 13000000000)', '您的快件正在派送，派件员: 示例（13000000000）'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/95000|热线/);
    // A parcel still waiting there, and a round whose sentence names no courier.
    value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Example驿站' });
    round.description = '快递员正在派件，请保持电话畅通';
    expect(parseYto(value, NUMBER).events?.[1]!.description).toBe('Out for delivery');
  });

  it('reads the place of a pickup and of a round sent without one from their sentences, and the courier the round opens with', () => {
    const value = fixture();
    const own = '（95000和13000号段的示例号码为圆通快递员专属号码，来电请放心接听）';
    const round = { waybillNo: NUMBER, opTime: '2026-01-04 08:00:00', opCode: '710', opName: '派件扫描', description: `【示例市示例区】的示例（13000000000）正在为您派件${own}` };
    const pickup = { waybillNo: NUMBER, opTime: '2026-01-02 08:00:00', opCode: '310', opName: '揽收扫描', description: '您的快件在【示例市】已揽收，揽收人: 示例（13000000000）' };
    value[0].waybillProcessInfo = [round, pickup];
    const [out, picked] = parseYto(value, NUMBER).events!;
    expect(out).toMatchObject({ description: 'Out for delivery (示例, 13000000000)', location: '示例市示例区', stage: 'out_for_delivery' });
    expect(picked).toMatchObject({ description: 'Picked up', location: '示例市', stage: 'accepted' });
    // Each takes over its row stored without a place, the round's under the words it was read as naming; one stored elsewhere stays.
    const policy = sameInstantIdentityPolicy('yto', { supportsScanMatching: true })!;
    const row = (description: string, location: string, providerCode: string) => ({ description, location, providerCode, stage: 'in_transit' });
    expect(policy.matches!(row(out!.description!, '示例市示例区', '710'), row('Out for delivery (专属号码, 13000000000)', '', '710'))).toBe(true);
    expect(policy.matches!(row('Picked up', '示例市', '310'), row('Picked up', '', '310'))).toBe(true);
    expect(policy.matches!(row('Picked up', '示例市', '310'), row('Picked up', '示例县', '310'))).toBe(false);
    expect(policy.matches!(row('Picked up', '', '310'), row('Picked up', '示例市', '310'))).toBe(false);
  });

  it('tells neither the point a parcel has left nor who signed before it moved on', () => {
    const value = fixture();
    const rows = value[0].waybillProcessInfo;
    const [signed, stored] = rows;
    const at = (row: object, opTime: string, fields: object = {}) => ({ ...row, opTime, ...fields });
    // Taken out of the locker by the courier, then signed for elsewhere without a name.
    rows.splice(0, 1, at(signed, '2026-01-04 18:00:00', { description: '您的快件已签收。' }), at(stored, '2026-01-04 11:00:00', { opCode: '756', opName: '小件员取出', description: '快递员正在处理中' }));
    const moved = parseYto(value, NUMBER);
    expect(moved).toMatchObject({ current_stage: 'delivered' });
    expect(moved).not.toHaveProperty('pickup_point');
    rows.splice(2, 0, signed);
    const again = parseYto(value, NUMBER);
    expect(again.events?.slice(0, 4).map(event => event.stage)).toEqual(['delivered', 'in_transit', 'delivered', 'ready_for_pickup']);
    for (const field of ['signed_by', 'pickup_point']) expect(again).not.toHaveProperty(field);
  });

  it('names the point of a waiting or collected parcel in each form its sentence takes', () => {
    const value = fixture();
    const [signed, stored] = value[0].waybillProcessInfo;
    signed.description = '您的快件已签收，签收人: 示例。';
    const help = '，如有取件码问题或找不到包裹等问题，请联系站点：13000000000，或联系快递员:13000000000，或致电专属客服95000。感谢使用圆通速递，期待再次为您服务！';
    const point = () => normalizeCarrierResult(parseYto(value, NUMBER)).pickup_point;
    for (const [description, expected] of [
      [`您的快件已到达[代收点](示例小店)示例路1号，请及时取件${help}`, '示例小店\n示例路1号'],
      [`您的快件已到达[代收点](示例驿站)示例驿站，请及时取件${help}`, '示例驿站'],
      [`您的快件已到达[代收点]示例路1号，2栋，请及时取件${help}`, '示例路1号，2栋'],
      [`您的快件已到达[示例驿站]示例路1号101室，请您及时取件${help}`, '示例驿站\n示例路1号101室'],
      [`您的快件已到达[示例驿站]请到示例圆通取件，请您及时取件${help}`, '示例驿站\n示例圆通'],
      [`您的快件已到达[示例驿站]快递到达示例园区，请您及时取件${help}`, '示例驿站\n示例园区'],
      ['您的快件已存放至【Example驿站】，请您及时取件', 'Example驿站'],
    ] as const) {
      stored.description = description;
      expect(point(), description).toBe(expected);
    }
    // The delivery names where the parcel was collected, or only the kind of point.
    signed.description = '您的快件已领取，收件人在[示例超市]取件（凭取件码领取），如有疑问请联系站点：13000000000';
    expect(point()).toBe('示例超市');
    signed.description = '您的快件已投递，收件人在[示例超市]取件（凭取件码签收），如有疑问请联系站点：13000000000';
    expect(point()).toBe('示例超市');
    signed.description = '您的快件已领取，收件人在[代收点]取件（凭取件码领取），如有疑问请联系站点：13000000000';
    expect(point()).toBe('Example驿站');
    // The wait gave the address too, which the delivery's name for the same point doesn't take away.
    stored.description = `您的快件已到达[示例驿站]示例路1号101室，请您及时取件${help}`;
    signed.description = '您的快件已领取，收件人在[示例路101示例驿站]取件（凭取件码领取），如有疑问请联系站点：13000000000';
    expect(point()).toBe('示例驿站\n示例路1号101室');
  });

  it("reads a warehouse's check-in, under the station's code, as no parcel to collect", () => {
    const value = fixture();
    value[0].waybillProcessInfo.shift();
    const scan = value[0].waybillProcessInfo[0];
    scan.description = '您的包裹已到达【示例仓】，仓库正在验收中，请耐心等待，如有疑问请联系13000000000';
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: "At the recipient's warehouse, being checked in" });
    expect(result).not.toHaveProperty('pickup_point');
    expect(result.events?.[0]).toMatchObject({ provider_code: '751', stage: 'in_transit', original_description: scan.description });
    expect(ytoScan('您的包裹即将到达商家仓库，正在验收中')).toMatchObject({ stage: 'in_transit', wording: "At the recipient's warehouse, being checked in" });
    // It takes over the row stored as a parcel waiting in a locker, and no other scan does.
    const policy = sameInstantIdentityPolicy('yto', { supportsScanMatching: true })!;
    const row = (description: string, providerCode = '751') => ({ description, location: '', providerCode, stage: 'in_transit' });
    const stored = row('In a parcel locker or pickup station');
    expect(policy.matches!(row(result.events![0]!.description!), stored)).toBe(true);
    expect(policy.matches!(row(result.events![0]!.description!, '710'), stored)).toBe(false);
    expect(policy.matches!(row('Out for delivery'), stored)).toBe(false);
  });

  it('answers for its last sentence as a provider copies it, without a code', () => {
    const answer = (description: string, providerCode?: string) => statusMapAnswer({ carrier: 'yto', providerCode, description });
    for (const [description, stage] of [
      ['您的快件已投递', 'delivered'], ['您的快件已投递，收件人:示例门口。如遇找不到包裹等问题，请联系', 'delivered'],
      ['您的快件已投递，收件人在[示例驿站]取件（凭取件码签收），如有疑问请联系站点', 'delivered'], ['您的快件已领取', 'delivered'],
      ['快件已领取', 'delivered'], ['您的快件已领取，收件人在[示例驿站]取件（凭取件码领取），如有疑问请联系站点', 'delivered'],
      // Signed for on the way back: the sender has it.
      ['您的快件已投递，收件人: 退回。', 'returned'],
    ] as const) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage });
      expect(relayedWordingStage('yto', description), description).toBe(stage);
    }
    // Waiting at a point for the recipient's code, or another sentence, which the shared rules read.
    for (const description of ['您的快件已投递，收件人凭取件码在【示例驿站】领取', '您的快件已投递至【示例驿站】，请及时取件', '您的快件已到达【示例转运中心】']) {
      expect(answer(description), description).toEqual({ kind: 'unknown' });
    }
  });

  it("reads the signature of a forwarder's warehouse that sends the parcel on as no delivery", () => {
    const value = fixture();
    const scan = value[0].waybillProcessInfo[0];
    scan.description = '您的包裹【示例仓】已验收成功，将由集运仓换单发往目的地。如遇物流问题，请联系快递员:13000000000';
    const wording = 'Accepted at the forwarding warehouse, which sends it on under a new number';
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: wording });
    for (const field of ['delivered_at', 'signed_by', 'pickup_point']) expect(result).not.toHaveProperty(field);
    expect(result.events?.[0]).toMatchObject({ description: wording, provider_code: '745', stage: 'in_transit', original_description: scan.description });
    const chinese = parseYto(value, NUMBER, true);
    expect(chinese).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '已验收成功，将由集运仓换单发往目的地' });
    for (const { last_status_text: description } of [result, chinese]) {
      expect(statusMapAnswer({ carrier: 'yto', providerCode: '745', description: description! })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'yto', providerCode: '745', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // It takes over the row stored as a delivery, in either language, and no other scan does.
    const policy = sameInstantIdentityPolicy('yto', { supportsScanMatching: true })!;
    const row = (description: string, providerCode = '745') => ({ description, location: '', providerCode, stage: 'in_transit' });
    for (const read of [result, chinese]) {
      for (const stored of ['Delivered', 'PDA正常签收扫描', wording, '已验收成功，将由集运仓换单发往目的地']) {
        expect(policy.matches!(row(read.last_status_text!), row(stored)), stored).toBe(true);
      }
      expect(policy.matches!(row(read.last_status_text!, '751'), row('Delivered'))).toBe(false);
      expect(policy.matches!(row(read.last_status_text!), row('In a parcel locker or pickup station', '751'))).toBe(false);
    }
    // A marketplace's transit warehouse does the same under its own name.
    scan.description = '您的包裹【示例中转仓】已验收成功，将由中转仓换单发往目的地。如遇物流问题，请联系快递员:13000000000';
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: wording });
    const transit = '已验收成功，将由中转仓换单发往目的地';
    expect(parseYto(value, NUMBER, true)).toMatchObject({ current_stage: 'in_transit', last_status_text: transit });
    expect(statusMapAnswer({ carrier: 'yto', providerCode: '745', description: transit })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const stored of ['Delivered', 'PDA正常签收扫描']) expect(policy.matches!(row(transit), row(stored)), stored).toBe(true);
    // The parcel leaving the branch for such a warehouse is no delivery either, nor a parcel to collect.
    for (const description of ['您的包裹已由【示例分部】发出，正在发往下一站，如有疑问请联系13000000000', '您的包裏运输中，正在发往【示例仓】，由该仓发往目的地。']) {
      for (const [opCode, opName, extTrack] of [['745', 'PDA正常签收扫描', {}], ['751', '入柜|入库', { signType: '2' }]] as const) {
        Object.assign(scan, { opCode, opName, extTrack, description });
        for (const [chinese, shown] of [[false, 'On its way to the next stop'], [true, '正在发往下一站']] as const) {
          const read = parseYto(value, NUMBER, chinese);
          expect(read, description).toMatchObject({ current_stage: 'in_transit', last_status_text: shown });
          for (const field of ['delivered_at', 'signed_by', 'pickup_point']) expect(read).not.toHaveProperty(field);
          for (const wording of [shown, description]) {
            expect(statusMapAnswer({ carrier: 'yto', providerCode: opCode, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
          }
        }
      }
    }
    for (const [shown, stored, code] of [['On its way to the next stop', 'Delivered', '745'], ['正在发往下一站', 'PDA正常签收扫描', '745'],
      ['On its way to the next stop', 'In a parcel locker or pickup station', '751'], ['正在发往下一站', '入柜|入库', '751'],
      ['On its way to the next stop', 'Returned to the sender', '745'], ['On its way to the next stop', '正在发往下一站', '751']] as const) {
      expect(policy.matches!(row(shown, code), row(stored, code)), stored).toBe(true);
    }
    expect(policy.matches!(row('On its way to the next stop'), row('Out for delivery'))).toBe(false);
    // It can be on its way back then, and the sender has it only once they sign.
    scan.ioTypeName = '退回一次';
    for (const [opCode, opName, extTrack] of [['745', 'PDA正常签收扫描', {}], ['751', '入柜|入库', { signType: '2' }]] as const) {
      Object.assign(scan, { opCode, opName, extTrack, description: '您的包裹已由【示例分部】发出，正在发往下一站，如有疑问请联系13000000000' });
      expect(parseYto(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'On its way to the next stop' });
      expect(parseYto(value, NUMBER).events![0]).toMatchObject({ stage: 'exception', provider_leg: 'return' });
    }
    Object.assign(scan, { opCode: '745', opName: 'PDA正常签收扫描', extTrack: {}, description: '您的快件已签收，签收人：示例' });
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
  });

  it('reads a station that brings the parcel to the door as the round, not as a parcel back on its way', () => {
    const value = fixture();
    const scan = value[0].waybillProcessInfo[0];
    Object.assign(scan, { opCode: '751', opName: '小件员取出', extTrack: { signType: '1' },
      description: '您好，快件已到达[菜鸟驿站](示例店)，站点已安排人员送货上门，快件正在派送中，请耐心等待，如有疑问请联系站点：13000000000' });
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(parseYto(value, NUMBER).events![0]).toMatchObject({ provider_code: '751', stage: 'out_for_delivery' });
    scan.description = '快件已从驿站取出，如有疑问请联系站点：13000000000';
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('reads the parcel brought to a transit warehouse that sends it on as no pickup', () => {
    const value = fixture();
    const scan = value[0].waybillProcessInfo[0];
    Object.assign(scan, { opCode: '751', opName: '入柜|入库', description: '您的包裹已送达【示例中转仓】，将由中转仓换单发往目的地，如有疑问请联系13000000000' });
    const wording = 'At the transit warehouse, which sends it on under a new number';
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: wording });
    expect(result).not.toHaveProperty('pickup_point');
    expect(result.events?.[0]).toMatchObject({ provider_code: '751', stage: 'in_transit', original_description: scan.description });
    expect(parseYto(value, NUMBER, true)).toMatchObject({ current_stage: 'in_transit', last_status_text: '入柜|入库' });
    // It takes over the locker row it was stored as.
    const policy = sameInstantIdentityPolicy('yto', { supportsScanMatching: true })!;
    const row = (description: string) => ({ description, location: '', providerCode: '751', stage: 'in_transit' });
    expect(policy.matches!(row(wording), row('In a parcel locker or pickup station'))).toBe(true);
    // A warehouse that does not say it sends the parcel on leaves the code its meaning.
    scan.description = '您的包裹已送达【示例中转仓】，如有疑问请联系13000000000';
    expect(parseYto(value, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it("reads YTO's sentence as 17TRACK relays it, whole or without the courier", () => {
    const sentence = '您的快件在【示例市】已揽收，揽收人: 示例（13000000000）';
    expect(ytoRelayedWording(`${sentence}【物流问题请致电（专属热线:95000）更快解决】`)).toBe(sentence);
    expect(ytoRelayedWording('快递员示例（13000000000）正在为您揽件')).toBe('快递员示例（13000000000）正在为您揽件');
    expect(withoutYtoContacts(`${sentence}【物流问题请致电（专属热线:95000）更快解决】`)).toBe('您的快件在【示例市】已揽收');
    expect(withoutYtoContacts('快递员示例（13000000000）正在为您揽件')).toBe('');
  });

  it.each(['return-type', 'signature'])('recognizes explicit %s return evidence', mode => {
    const value = fixture();
    if (mode === 'return-type') value[0].waybillProcessInfo[0].ioTypeName = '退回一次';
    else value[0].waybillProcessInfo[0].description = '您的快件已投递，收件人: 退回。Private synthetic courier 13000000000';
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.[0]).toMatchObject({ stage: 'returned', provider_leg: 'return' });
    expect(result.delivered_at).toBeUndefined();
    // Whoever took the parcel back is no recipient.
    expect(result).not.toHaveProperty('signed_by');
  });

  it('does not treat arrival at a collection point or station dispatch as recipient delivery', () => {
    const value = fixture(); value[0].waybillProcessInfo.shift();
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup' });
    value[0].waybillProcessInfo[0].extTrack.signType = '1';
    expect(parseYto(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parseYto(value, NUMBER).delivered_at).toBeUndefined();
  });

  it('keeps a security check in the network moving', () => {
    const value = fixture();
    value[0].waybillProcessInfo.splice(3, 0, { ...value[0].waybillProcessInfo[3],
      opCode: '996', opName: '冬运会安检', opTime: '2026-01-02 21:00:00', description: '快件已安检' });
    value[0].waybillProcessInfo.splice(0, 3);
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Security check' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '996', stage: 'in_transit' });
    // Ship24's copy of a centre's check, without a code: the check has to be passed.
    const relayed = (description: string) => statusMapAnswer({ carrier: 'yto', providerCode: null, description });
    expect(relayed('【示例集运中心】 安检扫描，安检通过，安检机（2号安检机）')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(relayed('【示例集运中心】 安检扫描，安检不通过')).toEqual({ kind: 'unknown' });
    // Sent from the branch to the warehouse that forwards it, which 17TRACK relays as a delivery.
    for (const wording of ['您的包裹已由【示例分部】发出，正在发往下一站，如有疑问请联系000', '您的包裏运输中，正在发往【示例仓】，由该仓发往目的地。如遇物流问题']) {
      expect(relayed(wording), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(relayed('您的包裹已到达【示例仓】，期待再次为您服务')).toEqual({ kind: 'unknown' });
  });

  it("reads the courier's own pickup as the pickup scan", () => {
    const value = fixture();
    const pickup = value[0].waybillProcessInfo.at(-1);
    value[0].waybillProcessInfo = [{ ...pickup, opCode: '310', opName: '业务员收件', opTime: '2026-01-01 08:00:00' }];
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'Picked up' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '310', stage: 'accepted', description: 'Picked up' });
  });

  it('leaves unknown operations unmapped even when earlier history was delivered', () => {
    const value = fixture();
    value[0].waybillProcessInfo.unshift({ ...value[0].waybillProcessInfo[0], opCode: 'NEW', opName: 'New operation', opTime: '2026-01-04 10:00:00' });
    const result = parseYto(value, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'New operation' });
    expect(result.current_stage).toBeUndefined(); expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it.each(['2026-02-30 18:00:00', '2026-01-03', '2026-01-03 25:00:00', 'unknown', ''])('keeps clock uncertainty %s without borrowing an older scan instant', clock => {
    const value = fixture(); value[0].waybillProcessInfo[0].opTime = clock;
    const result = parseYto(value, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(result.events?.[0]!.provider_time_text).toBe(clock || undefined);
    expect(result.events?.[1]!.time).toBe('2026-01-03T12:00:00+08:00');
  });

  it('reads a scan sent without its label or place by its code and the place its description names', () => {
    const value = fixture();
    const scans = value[0].waybillProcessInfo.filter((scan: { opCode: string }) => ['131', '171'].includes(scan.opCode));
    value[0].waybillProcessInfo = scans.map((row: Record<string, unknown>) => {
      const scan = { ...row }; delete scan.opName; delete scan.opOrgName;
      return { ...scan, description: scan.opCode === '171' ? '您的快件已经到达【Example arrival depot】【物流问题请致电（专属热线:95000）更快解决】'
        : '您的快件离开【Example departure hub】，已发往【Example arrival depot】' };
    });
    const result = parseYto(value, NUMBER);
    expect(result.events?.map(({ provider_code, stage, description, location }) => ({ provider_code, stage, description, location }))).toEqual([
      { provider_code: '171', stage: 'in_transit', description: 'Unloaded at a sorting centre', location: 'Example arrival depot' },
      { provider_code: '131', stage: 'in_transit', description: 'Loaded for transport', location: 'Example departure hub' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/95000|热线/);
    // The city a parcel passes through between centres is the place of its city information.
    const passing = structuredClone(value);
    passing[0].waybillProcessInfo = [{ waybillNo: NUMBER, opTime: '2026-01-04 12:59:34', opCode: '123', description: '快件途径示例市' },
      { waybillNo: NUMBER, opTime: '2026-01-04 06:50:03', opCode: '123', description: '快件途经示例自治州' }];
    expect(parseYto(passing, NUMBER).events?.map(({ provider_code, stage, description, location }) => ({ provider_code, stage, description, location }))).toEqual([
      { provider_code: '123', stage: 'in_transit', description: 'In transit', location: '示例市' },
      { provider_code: '123', stage: 'in_transit', description: 'In transit', location: '示例自治州' },
    ]);
    for (const description of ['快件途径示例市，请联系派件员13000000000', '快件途径', '快件城市信息']) {
      passing[0].waybillProcessInfo[0].description = description;
      expect(parseYto(passing, NUMBER).events?.[0]!.location, description).toBeUndefined();
    }
    // A contact in the first bracket is no place, and a code without a label of its own stays malformed.
    value[0].waybillProcessInfo[0].description = '您的快件已经到达【派件员 Example 13000000000】';
    expect(parseYto(value, NUMBER).events?.[0]!.location).toBeUndefined();
    value[0].waybillProcessInfo[0].opCode = '999';
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A code the website's client or a provider labels takes that label.
    value[0].waybillProcessInfo[0].opCode = '756';
    value[0].waybillProcessInfo[0].description = '您好，圆通速递快递员正在处理中，如有问题请联系物流客服。【Example depot】';
    expect(parseYto(value, NUMBER).events?.[0]).toMatchObject({ provider_code: '756', stage: 'in_transit' });
    // The locker or station code takes its label from its sign type: stored for collection, or taken back out.
    value[0].waybillProcessInfo[0].opCode = '751';
    value[0].waybillProcessInfo[0].description = '您的快件已存放至【Example驿站】，请您及时取件';
    expect(parseYto(value, NUMBER).events?.[0]).toMatchObject({ provider_code: '751', stage: 'ready_for_pickup', description: 'In a parcel locker or pickup station' });
    value[0].waybillProcessInfo[0].extTrack = { signType: '1' };
    expect(parseYto(value, NUMBER).events?.[0]).toMatchObject({ stage: 'in_transit', description: 'Taken out of the locker by the courier' });
  });

  it("reads an overseas centre's bagging, loading and dispatch after its receipt as transit, under their own labels", () => {
    const number = 'YTG990000000017';
    const reply = [{ waybillNo: number, waybillProcessInfo: [
      { waybillNo: number, opTime: '2026-01-05 08:14:09', opCode: 'GETON', description: 'Example port,已发出' },
      { waybillNo: number, opTime: '2026-01-03 21:07:51', opCode: 'WHSM', description: 'Example centre,已发出' },
      { waybillNo: number, opTime: '2026-01-03 21:02:23', opCode: 'DDS', description: 'Example centre,已上车' },
      { waybillNo: number, opTime: '2026-01-02 16:16:50', opCode: 'SETBAG', description: 'Example centre,已建包' },
      { waybillNo: number, opTime: '2026-01-02 14:50:15', opCode: 'DEBUS', description: 'Example centre,已收入' },
    ] }];
    expect(parseYto(reply, number).events?.map(({ provider_code, stage, description }) => [provider_code, stage, description])).toEqual([
      ['GETON', 'in_transit', '已发出'], ['WHSM', 'in_transit', '已发出'], ['DDS', 'in_transit', '已上车'], ['SETBAG', 'in_transit', '已建包'], ['DEBUS', 'in_transit', 'Received at a sorting centre']]);
    for (const [providerCode, description] of [['SETBAG', '已建包'], ['DDS', '已上车'], ['WHSM', '已发出'], ['GETON', '已发出']] as const) {
      expect(statusMapAnswer({ carrier: 'yto', providerCode, description }), providerCode).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads a YTO Global waybill's overseas centre scans in China time, with the centre their description names", async () => {
    const number = 'YTG990000000017';
    const reply = [{ waybillNo: number, waybillProcessInfo: [
      { waybillNo: number, opTime: '2026-01-02 16:46:08', opCode: 'SENT_SCAN', description: 'Example centre,派送扫描' },
      { waybillNo: number, opTime: '2026-01-02 12:10:44', opCode: 'DEBUS', description: 'Example centre,已收入' },
      { waybillNo: number, opTime: '2026-01-02 12:09:35', opCode: 'PU_PICKUP_SUCCESS', description: 'Example centre,已揽收' },
    ] }];
    expect(parseYto(reply, number)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery',
      last_update: '2026-01-02T16:46:08+08:00', events: [
        { provider_code: 'SENT_SCAN', stage: 'out_for_delivery', description: 'Out for delivery', time: '2026-01-02T16:46:08+08:00', location: 'Example centre' },
        { provider_code: 'DEBUS', stage: 'in_transit', description: 'Received at a sorting centre', time: '2026-01-02T12:10:44+08:00', location: 'Example centre' },
        { provider_code: 'PU_PICKUP_SUCCESS', stage: 'accepted', description: 'Picked up', time: '2026-01-02T12:09:35+08:00', location: 'Example centre' },
      ] });
    expect(parseYto(reply, number).events?.[0]!.local_time).toBeUndefined();
    expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'yto', confidence: 'high' });
    expect(detectCarrierMatch('YTG99000000001').carrier).not.toBe('yto');
    // A centre's code of its own, without a label, takes the label its description gives after
    // the centre, keeps no stage, and does not stop the lookup.
    reply[0]!.waybillProcessInfo.unshift({ waybillNo: number, opTime: '2026-01-02 17:18:58', opCode: 'NEW_WORDED_CODE', description: 'Example depot,派送中' });
    const later = parseYto(reply, number);
    expect(later).toMatchObject({ status: 'unknown', last_status_text: '派送中', last_update: '2026-01-02T17:18:58+08:00' });
    expect(later.events?.[0]).toEqual({ provider_code: 'NEW_WORDED_CODE', description: '派送中', time: '2026-01-02T17:18:58+08:00', location: 'Example depot' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } }));
    const tracked = await createTracker({ fetcher, env: {}, providers: [] }).track({ carrier: 'yto', number });
    expect(tracked.result.events?.map(event => event.provider_code)).toEqual(['NEW_WORDED_CODE', 'SENT_SCAN', 'DEBUS', 'PU_PICKUP_SUCCESS']);
    // Without the centre, the description's clauses before a contact are the label.
    reply[0]!.waybillProcessInfo[0]!.description = '派送中，派件员 13000000000';
    expect(parseYto(reply, number).events?.[0]).toMatchObject({ description: '派送中' });
    expect(parseYto(reply, number).events?.[0]!.location).toBeUndefined();
    // A description that opens with a contact is its own label, and a code of digits needs its own.
    reply[0]!.waybillProcessInfo[0]!.description = '派件员 13000000000';
    expect(parseYto(reply, number).events?.[0]).toMatchObject({ description: '派件员 13000000000' });
    reply[0]!.waybillProcessInfo[0] = { waybillNo: number, opTime: '2026-01-02 17:18:58', opCode: '999', description: 'Example depot,派送中' };
    expect(() => parseYto(reply, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    reply[0]!.waybillProcessInfo.shift();
    // A centre's delivery has a code numbered after its word.
    reply[0]!.waybillProcessInfo.unshift({ waybillNo: number, opTime: '2026-01-02 18:20:11', opCode: 'SIGN_01', description: 'Example centre,签收成功' });
    const delivered = parseYto(reply, number);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-02T18:20:11+08:00' });
    expect(delivered.events?.[0]).toMatchObject({ provider_code: 'SIGN_01', stage: 'delivered', description: 'Delivered', location: 'Example centre' });
    expect(statusMapAnswer({ carrier: 'yto', providerCode: 'SIGN_01', description: '签收成功' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    reply[0]!.waybillProcessInfo.shift();
    // A centre's name that carries a contact is no place.
    reply[0]!.waybillProcessInfo[1]!.description = '派件员 13000000000,已收入';
    expect(parseYto(reply, number).events?.[1]!.location).toBeUndefined();
  });

  it.each([null, {}, { waybillNo: NUMBER, opCode: 'NEW' }, { waybillNo: NUMBER, opName: '下车扫描' }])('rejects malformed scans %s without dropping them', scan => {
    const value = fixture(); value[0].waybillProcessInfo.unshift(scan);
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('deduplicates exact rows and bounds output while preserving the newest evidence', () => {
    const value = fixture(); value[0].waybillProcessInfo.push(value[0].waybillProcessInfo[0]);
    const deduplicated = parseYto(value, NUMBER);
    expect(deduplicated.events).toHaveLength(6);
    expect(deduplicated.current_stage).toBe('delivered');
    expect(deduplicated.events?.[0]!.provider_code).toBe('745');
    expect(deduplicated.events?.[0]!.time).toBe('2026-01-03T18:00:00+08:00');
    for (let i = 0; i < 110; i++) value[0].waybillProcessInfo.unshift({ ...value[0].waybillProcessInfo[0], opOrgName: `Example depot ${i}` });
    expect(parseYto(value, NUMBER).events).toHaveLength(100);
    expect(parseYto(value, NUMBER).events?.[0]!.location).toBe('Example depot 109');
    value[0].waybillProcessInfo = Array.from({ length: 1001 }, () => value[0].waybillProcessInfo[0]);
    expect(() => parseYto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('backs the declared capabilities with synthetic history', () => {
    const capabilities = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities as string[];
    const result = parseYto(fixture(), NUMBER);
    const supported: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some(event => event.location)),
      courier_name: Boolean(result.courier_name), courier_phone: Boolean(result.courier_phone) };
    for (const capability of capabilities) expect(supported[capability], capability).toBe(true);
  });
});

describe('YTO domestic retrieval', () => {
  it('uses the actual anonymous JSON-array request without session bootstrap', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(instance.id).toBe('yto'); expect(instance.steps).toEqual(['direct', 'retry']);
    expect(normalizeYtoNumber('yt-0000000000001')).toBe(NUMBER);
    await instance.track({ number: NUMBER }); await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe('https://www.ytoexpress.com/ec/order/gwWaybillInfoList');
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error', body: JSON.stringify([NUMBER]) });
      const headers = new Headers(init?.headers);
      expect(headers.get('Content-Type')).toBe('application/json'); expect(headers.get('source')).toBe('PC');
      expect(headers.has('Cookie')).toBe(false); expect(headers.has('jwt-token')).toBe(false);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("keeps YTO's Chinese labels for a reader of Chinese, and a scan read in either language keeps its row", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    const english = await instance.track({ number: NUMBER });
    const chinese = await instance.track({ number: NUMBER, language: 'zh-CN' });
    expect(chinese.events?.map(event => event.description)).toEqual(['PDA正常签收扫描', '入柜|入库', '派件扫描 (Private synthetic courier, 13000000000)', '下车扫描', '装件入车扫描', '揽收扫描']);
    expect(chinese.last_status_text).toBe('PDA正常签收扫描');
    expect(english.events?.[0]?.description).toBe('Delivered');
    for (const language of ['en-GB', 'fr', 'ja', '']) expect(await instance.track({ number: NUMBER, language })).toEqual(english);
    const unworded = (result: typeof english) => result.events?.map(event => ({ ...event, description: '' }));
    expect(unworded(chinese)).toEqual(unworded(english));
    expect(chinese.current_stage).toBe(english.current_stage);
    const policy = sameInstantIdentityPolicy('yto', { supportsScanMatching: true })!;
    const row = (event: NonNullable<typeof english.events>[number]) => ({ time: event.time!, stage: event.stage ?? '',
      description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '' });
    chinese.events?.forEach((event, index) => {
      const other = english.events![index]!;
      expect(statusMapAnswer({ carrier: 'yto', providerCode: event.provider_code!, description: event.description! }))
        .toEqual(statusMapAnswer({ carrier: 'yto', providerCode: other.provider_code!, description: other.description! }));
      expect(policy.matches!(row(event), row(other)), event.description).toBe(true);
      expect(policy.matches!(row(other), row(event)), event.description).toBe(true);
      expect(policy.matches!(row(event), { ...row(other), location: 'Another depot' })).toBe(false);
    });
  });

  it.each(['123', 'YT0000000000001,OTHER', 'YT0000000000001&query=OTHER'])('rejects invalid input %s before I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YtoTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[401, 'challenge'], [403, 'challenge'], [404, 'transport'], [410, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps endpoint HTTP %s separate from parcel absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new YtoTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    // An HTTP status is never sent again.
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('tries once more after a read that does not reach the site', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify(fixture())));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new YtoTracker({ fetcher, recorder }).fetch(NUMBER, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    // YTO's own addresses first, then the website's CDN name.
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['https://www.ytoexpress.com/ec/order/gwWaybillInfoList',
      'https://www.yto.net.cn/ec/order/gwWaybillInfoList']);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify([NUMBER]) });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'retry', outcome: 'ok' }));
  });

  it('gives a hanging first read half of the budget and the retry the rest', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const lookup = expect(new YtoTracker({ fetcher }).fetch(NUMBER, { budgetMs: 10_000 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await lookup;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toEqual([5_000, 10_000]);
  });

  it('waits for a slow feed inside recognition’s short budget', async () => {
    const clock = fakeBudgetClock();
    const { fetcher } = delayedFetcher([{ afterMs: 2_500, reply: () => new Response(JSON.stringify(fixture())) }]);
    const recognizer = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(clock.settle(recognizer.recognize!(NUMBER, { budgetMs: 3_000 }))).resolves.toMatchObject({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('recognizes a waybill with scans, gives no verdict on an echo without scans and asks nothing for a number YTO does not issue', async () => {
    // Synthetic: a G waybill, the form low detection leaves to recognition.
    const waybill = 'G00000000001';
    const scanned = fixture();
    scanned[0].waybillNo = waybill;
    for (const row of scanned[0].waybillProcessInfo) row.waybillNo = waybill;
    const reply = (value: unknown) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(value)));
    const recognizer = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(recognizer(reply(scanned)).recognize!(waybill)).resolves.toMatchObject({ known: true, lastActivityAt: '2026-01-03T10:00:00.000Z' });
    // The feed answers a waybill not scanned yet the same way as one YTO never issued.
    await expect(recognizer(reply([{ waybillNo: waybill }])).recognize!(waybill)).rejects.toThrow(NoHistoryError);
    const unused = vi.fn<typeof fetch>();
    await expect(recognizer(unused).recognize!('ABC123')).resolves.toEqual({ known: false });
    expect(unused).not.toHaveBeenCalled();
  });

  it('propagates cancellation, fractional deadlines and streaming limits', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new YtoTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted(); return new Response(JSON.stringify(fixture()));
    });
    await expect(new YtoTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new YtoTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
