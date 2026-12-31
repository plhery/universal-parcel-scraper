import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { scanTemplate } from '../../core/status/templates.js';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { askedOnlyWhenNamed, outsideCountryLast } from '../../core/testing/recognition.js';
import { universalCarrierHints } from '../../providers/shared/hints.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, YundaTracker } from './adapter.js';
import { solveYundaSlider } from './challenge.js';
import { normalizeYundaNumber, parseYunda } from './parser.js';
import { yundaStatus } from './status.js';

const NUMBER = '0000000000001';
const OTHER = '0000000000002';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
const challenge = () => JSON.parse(readFileSync(new URL('./fixtures/challenge.json', import.meta.url), 'utf8'));
const rows = (value: ReturnType<typeof fixture>) => value.data.logistic[NUMBER].gn;
const png = async (pixels: Buffer, width: number, height: number) => (await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()).toString('base64');

describe('Yunda domestic history', () => {
  it('binds every scan, reads China time, preserves partial history, reads the recipient address and keeps each scan\'s sentence', () => {
    const result = normalizeCarrierResult(parseYunda(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', timezone: 'Asia/Shanghai',
      last_update: '2026-01-03T18:00:00+08:00', delivered_at: '2026-01-03T18:00:00+08:00' });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'accepted']);
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', provider_code: '已签收', location: '示例市' });
    expect(result.receiver_address).toBe('Synthetic address\n示例市');
    // The sender, the recipient's phone and the signature image stay out; the sentence keeps the courier.
    expect(result.events?.[0]?.original_description).toBe('【示例市】Synthetic courier 13000000001, recipient Synthetic recipient, address Synthetic address');
    expect(JSON.stringify(result)).not.toMatch(/Private synthetic|13000000000|weight|qianshou/);
    const declared = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities as string[];
    const waiting = fixture(); rows(waiting).pop();
    rows(waiting).at(-1).trackRecord = '【示例市】快件已到达示例驿站，取件码：0-0-0000，请及时领取';
    const evidence: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some(event => event.location)),
      pickup_point: Boolean(result.pickup_point), courier_name: Boolean(result.courier_name), courier_phone: Boolean(result.courier_phone),
      pickup_code: Boolean(parseYunda(waiting, NUMBER).pickup_code),
        destination_country: finishAdapterAnswer('yunda', result).destination_country === 'CN' };
    for (const capability of declared) expect(evidence[capability], capability).toBe(true);
  });

  it('names who signed, and keeps a pickup code out of the sentence', () => {
    const value = fixture(); rows(value).at(-1).trackRecord = '【示例市】您的快件已签收，签收人：示例人，如有疑问请联系派件员';
    rows(value).at(-2).trackRecord = '【示例市】快件已到达示例驿站，取件码：0-0-0000，请及时领取';
    const result = parseYunda(value, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: '示例人' });
    expect(viewerText(result)).not.toContain('示例人');
    // The code is of no use once the parcel is collected.
    expect(result).not.toHaveProperty('pickup_code');
    expect(result.events?.slice(0, 2).map(event => event.original_description)).toEqual([
      '【示例市】您的快件已签收，签收人：示例人，如有疑问请联系派件员', '【示例市】快件已到达示例驿站，请及时领取']);
    for (const mark of ['签收人：已签收', '签收人是寄件人', '签收人：123']) {
      rows(value).at(-1).trackRecord = mark;
      expect(parseYunda(value, NUMBER), mark).not.toHaveProperty('signed_by');
    }
    // A delivery can name who took it as the recipient. A masked name stays as written, and a phone is no name.
    for (const [taken, name] of [['同事', '同事'], ['示*', '示*'], ['*例', '*例'], ['同事 13000000000', '同事'], ['示*130****0000', '示*'],
      ['13000000000', undefined], ['130****0000', undefined], ['退回', undefined]] as const) {
      rows(value).at(-1).trackRecord = `【示例市】您的快件已投递，收件人：${taken}，如有疑问请电联快递员：示例员(13000000001)`;
      expect(parseYunda(value, NUMBER).signed_by, taken).toBe(name);
    }
  });

  it('names the courier to call and their phone, and no phone of a station, the branch or complaints', () => {
    const value = fixture();
    const others = '网点电话：0000-00000000，投诉电话：13000000003';
    rows(value).at(-1).trackRecord = `【代收点】您的快件已投递，如有疑问请电联代收点：13000000002，快递员：另一员(13000000004)，${others}`;
    const result = parseYunda(value, NUMBER);
    expect(result).toMatchObject({ courier_name: '另一员', courier_phone: '13000000004' });
    expect(viewerText(result)).not.toMatch(/另一员|13000000004/);
    // The newest scan that names one.
    rows(value).at(-1).trackRecord = `您的快件已投递，${others}`;
    expect(parseYunda(value, NUMBER)).toMatchObject({ courier_name: '示例员', courier_phone: '13000000001' });
    for (const words of ['请联系派件员', '【代收点】快递员取出，提货点：示例花园1号柜', '请电联快递员：13000000001', others]) {
      rows(value).at(-2).trackRecord = words;
      expect(parseYunda(value, NUMBER), words).not.toHaveProperty('courier_name');
    }
  });

  it('names the courier of the round while it is under way, and only that round\'s', () => {
    const value = fixture();
    rows(value).splice(-2);
    const last = () => rows(value).at(-1);
    const round = '【示例市】示例网点公司(0000-0000000) 快递员 示例员(13000000001) 正在为您派送【00000为韵达快递员外呼专属号码，请放心接听】';
    last().trackRecord = round;
    const result = normalizeCarrierResult(parseYunda(value, NUMBER));
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', courier_name: '示例员', courier_phone: '13000000001' });
    expect(viewerText(result)).not.toMatch(/示例员|13000000001/);
    // Words after the role that no phone follows are no name.
    for (const words of ['【示例市】快递员 正在为您派送', '【示例市】快递员 正在为您派送，网点电话(0000-0000000)', '【00000为韵达快递员外呼专属号码】']) {
      last().trackRecord = words;
      expect(parseYunda(value, NUMBER), words).not.toHaveProperty('courier_name');
    }
    // Another round, which a shop does: the courier of the one before is not on it.
    last().trackRecord = round;
    rows(value).push({ ...last(), scanTm: '2026-01-04 09:00:00', trackRecord: '【示例市】您的包裹将提供送货上门服务，服务由 示例商店 提供。如有问题可致电：13000000002。' });
    expect(parseYunda(value, NUMBER)).not.toHaveProperty('courier_name');
    // Nor is a courier once the parcel has moved on.
    last().trackRecord = round;
    expect(parseYunda(value, NUMBER)).toMatchObject({ courier_name: '示例员' });
    rows(value).push({ ...last(), scanTm: '2026-01-04 20:00:00', status: '运输中', trackRecord: '【示例市】已离开示例网点' });
    const moved = parseYunda(value, NUMBER);
    expect(moved.current_stage).toBe('in_transit');
    for (const field of ['courier_name', 'courier_phone']) expect(moved).not.toHaveProperty(field);
    expect(moved.events![0]).toMatchObject({ description: 'Left a carrier facility', original_description: '【示例市】已离开示例网点' });
    // The round back is its sender's.
    rows(value).push({ ...last(), scanTm: '2026-01-05 09:00:00', status: '运输中', trackRecord: '【示例市】退回件扫描' });
    rows(value).push({ ...last(), scanTm: '2026-01-06 09:00:00', status: '派送中', trackRecord: round });
    const back = parseYunda(value, NUMBER);
    expect(back.events?.[0]).toMatchObject({ provider_leg: 'return' });
    expect(back).not.toHaveProperty('courier_name');
  });

  it('tells the move Yunda labels 运输中 by the sentence under it', () => {
    const moved = (trackRecord: string, status = '运输中') => {
      const value = fixture(); Object.assign(rows(value).at(-1) as object, { status, trackRecord });
      const { description, stage, provider_code } = parseYunda(value, NUMBER).events![0]!;
      return { description, stage, template: scanTemplate('yunda', { providerCode: provider_code!, description: description! })?.id };
    };
    const hotline = '（如遇物流问题无需找商家/平台，拨打专属电话：13000000003为您解决，或关注“韵达快递”官方微信公众号获取实时物流信息）';
    for (const [sentence, description, template] of [
      [`【示例市】已到达 示例分拨交付中心${hotline}`, 'Arrived at a sorting center (示例分拨交付中心)', 'arrived_sorting_center'],
      [`【示例市】已到达 示例公司[90000-001]${hotline}`, 'Arrived at a carrier facility (示例公司)', 'arrived_facility'],
      [`【示例市】已离开 示例分拨交付中心；发往 另一分拨交付中心。因运输距离较远，预计将在【1月3日】到达示例市，请您放心${hotline}`, 'Left the sorting center for 另一分拨交付中心', 'departed_sorting_center'],
      [`【示例市】已离开 示例公司示例分部[90000-001]；发往 示例分拨交付中心${hotline}`, 'Left a carrier facility for 示例分拨交付中心', 'departed_facility'],
      ['正在示例途运输中，车辆临近【示例市】，距离下一站 【示例分拨交付中心】 约【12】公里', 'On the way near 示例市, about 12 km from 示例分拨交付中心', 'on_the_way'],
      ['【示例市】示例说明', 'In transit', 'on_the_way'],
    ] as const) expect(moved(sentence), sentence).toEqual({ description, stage: 'in_transit', template });
    // A pickup's own label says it.
    expect(moved('【示例市】已到达 示例公司', '已揽件').description).toBe('Picked up');
  });

  it('names the station or locker the parcel waits at, and the one it was collected from', () => {
    const value = fixture();
    const last = () => rows(value).at(-1);
    const point = () => normalizeCarrierResult(parseYunda(value, NUMBER)).pickup_point;
    // The wait's own station, for a delivery that names none.
    expect(point()).toBe('示例驿站\n示例路1号');
    last().trackRecord = '【代收点】您的快件已投递，收件人凭取件码在【另一驿站(示例路2号)】领取，如有疑问请电联代收点：13000000002，快递员：示例员(13000000001)';
    expect(point()).toBe('另一驿站\n示例路2号');
    // How it was signed for, in place of the address: the wait's own scan has it, and another station is named alone.
    const collectedAt = (place: string) => { last().trackRecord = `【代收点】您的快件已投递，收件人凭取件码在【${place}】领取，如有疑问请电联代收点：13000000002`; };
    collectedAt('示例驿站(已签收签收人凭取货码签收)');
    expect(point()).toBe('示例驿站\n示例路1号');
    collectedAt('示例驿站（18点00-20点00）(已签收签收人是本人)');
    expect(point()).toBe('示例驿站\n示例路1号');
    collectedAt('示例驿站（服务热线00000000）(示例路1号)');
    expect(point()).toBe('示例驿站\n示例路1号');
    collectedAt('另一驿站(已签收签收人凭取货码签收)');
    expect(point()).toBe('另一驿站');
    // While it waits; a locker whose address is its name again is named once.
    rows(value).pop();
    expect(point()).toBe('示例驿站\n示例路1号');
    last().trackRecord = '【代收点】您的快件已暂存至示例花园1号柜，地址：示例花园1号柜，请及时领取签收';
    expect(point()).toBe('示例花园1号柜');
    // The code that releases it is no part of the address.
    last().trackRecord = '【代收点】您的快件已暂存至示例花园1号柜，地址：示例路1号 取件码：0-0-0000，请及时领取签收';
    expect(point()).toBe('示例花园1号柜\n示例路1号');
    const waiting = normalizeCarrierResult(parseYunda(value, NUMBER));
    expect(waiting.pickup_code).toBe('0-0-0000');
    expect(viewerText(waiting)).not.toContain('0-0-0000');
    // A station's telephone before its address.
    last().trackRecord = '【代收点】您的快件已暂存至示例便利店(服务热线00000000)(示例路3号)，请及时领取签收，如有取件码问题请电联站点：13000000002';
    expect(point()).toBe('示例便利店\n示例路3号');
    for (const alone of ['服务热线00000000', '08点00-19点00']) {
      last().trackRecord = `【代收点】您的快件已暂存至示例便利店(${alone})，请及时领取签收，如有取件码问题请电联站点：13000000002`;
      expect(point(), alone).toBe('示例便利店');
    }
    // A station's own notice in place of its address, and one that gives its hours and its address in brackets.
    last().trackRecord = '【代收点】您的快件已暂存至示例花园1号店，地址：快件已暂存至示例花园1号店示例驿站如有疑问请联系13000000000，请及时领取签收';
    expect(point()).toBe('示例花园1号店示例驿站');
    last().trackRecord = '【代收点】您的快件已暂存至示例小区服务站(08点00-19点00)(快件已暂存至示例小区示例店对面如有疑问请联系13000000000)，请及时领取签收，如有取件码问题';
    expect(point()).toBe('示例小区服务站\n示例小区示例店对面');
    expect(normalizeCarrierResult(parseYunda(value, NUMBER)).pickup_hours).toEqual({ time_zone: 'Asia/Shanghai',
      read_at: parseYunda(value, NUMBER).last_update, week: Array.from({ length: 7 }, () => [['08:00', '19:00']]) });
    expect(parseYunda(value, NUMBER)).not.toHaveProperty('pickup_code');
    last().trackRecord = '【代收点】您的快件已暂存至示例小区服务站(示例路1号)，请及时领取签收';
    expect(point()).toBe('示例小区服务站\n示例路1号');
    expect(parseYunda(value, NUMBER)).not.toHaveProperty('pickup_hours');
    last().trackRecord = '【代收点】您的快件已暂存至示例花园1号柜，地址：示例路1号，请及时领取签收';
    // The courier takes it out again: it waits nowhere, and a delivery to the door names no point.
    rows(value).push({ ...last(), scanTm: '2026-01-04 09:00:00', status: '派送中', trackRecord: '【代收点】快递员取出，提货点：示例花园1号柜(示例花园1号柜)' });
    expect(point()).toBeUndefined();
    rows(value).push({ ...last(), scanTm: '2026-01-04 11:00:00', status: '已签收', trackRecord: '【示例市】您的快件已签收，签收人：示例人' });
    expect(point()).toBeUndefined();
    // Nor does one the station sent back to the branch, or whose delivery follows such a move.
    rows(value).splice(-2, 2, { ...last(), scanTm: '2026-01-04 09:00:00', status: '运输中', trackRecord: '【示例市】已离开示例网点' });
    expect(point()).toBeUndefined();
    rows(value).push({ ...last(), scanTm: '2026-01-04 11:00:00', status: '已签收', trackRecord: '【示例市】您的快件已签收，签收人：示例人' });
    expect(point()).toBeUndefined();
    // On the way back it waits for the sender.
    const back = fixture();
    rows(back).at(-3).trackRecord = '【示例市】快件已退回寄件网点';
    expect(parseYunda(back, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it('reads the recipient city alone, or the address alone when it names the city', () => {
    const value = fixture();
    delete value.data.order[NUMBER].receiverDetailAddress;
    expect(parseYunda(value, NUMBER).receiver_address).toBe('示例市');
    value.data.order[NUMBER].receiverDetailAddress = '示例市 Synthetic address';
    expect(parseYunda(value, NUMBER).receiver_address).toBe('示例市 Synthetic address');
    value.data.order = [];
    delete value.data.logistic[NUMBER].receiverCity;
    expect(parseYunda(value, NUMBER)).not.toHaveProperty('receiver_address');
  });

  it.each(['order-map', 'history-map', 'mixed-scan', 'missing-scan', 'extra-result'])('rejects %s identity ambiguity', mode => {
    const value = fixture();
    if (mode === 'order-map') { value.data.order[OTHER] = value.data.order[NUMBER]; delete value.data.order[NUMBER]; }
    if (mode === 'history-map') { value.data.logistic[OTHER] = value.data.logistic[NUMBER]; delete value.data.logistic[NUMBER]; }
    if (mode === 'mixed-scan') rows(value)[0].mailNo = OTHER;
    if (mode === 'missing-scan') delete rows(value)[0].mailNo;
    if (mode === 'extra-result') value.data.logistic[OTHER] = value.data.logistic[NUMBER];
    expect(() => parseYunda(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads an order without a history as a booked waybill that waits for its first scan', () => {
    // Yunda leaves the order's fields blank then, and writes the empty history as a list.
    for (const logistic of [[], {}]) {
      expect(() => parseYunda({ code: 200, data: { order: { [NUMBER]: { senderName: '', receiverName: '', receiverDetailAddress: '' } }, logistic } }, NUMBER))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    }
    expect(() => parseYunda({ code: 200, data: { order: { [OTHER]: {} }, logistic: [] } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps empty maps and absent domestic scans inconclusive', () => {
    for (const data of [{ order: [], logistic: [] },
      { order: {}, logistic: { [NUMBER]: { gn: [], gj: [] } } },
      { order: {}, logistic: { [NUMBER]: { gn: [], gj: [{ status: 'International' }] } } }]) {
      expect(() => parseYunda({ code: 200, data }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // Only both maps empty is Yunda's answer that it shows nothing under the number.
    expect(() => parseYunda({ code: 200, data: { order: [], logistic: [] } }, NUMBER)).toThrow(expect.objectContaining({ reason: 'portal_not_found' }));
    expect(() => parseYunda({ code: 200, data: { order: {}, logistic: { [NUMBER]: { gn: [], gj: [] } } } }, NUMBER)).toThrow(expect.not.objectContaining({ reason: 'portal_not_found' }));
    for (const code of [404, 500]) expect(() => parseYunda({ code, msg: 'Failure' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYunda({ code: 401, msg: '校验失败' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseYunda({ code: 400, msg: '验证码错误' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it.each([null, {}, { code: '200' }, { code: 200, data: null }, { code: 200, data: { order: [1], logistic: [] } }])('rejects malformed envelope %s', value => {
    expect(() => parseYunda(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['NEW', '__proto__', 'constructor', 'toString'])('keeps unrecognized label %s unknown', label => {
    const value = fixture(); rows(value).at(-1).status = label;
    const result = normalizeCarrierResult(parseYunda(value, NUMBER));
    expect(yundaStatus(label)).toBeNull();
    expect(result).toMatchObject({ status: 'unknown', last_status_text: label });
    expect(result).not.toHaveProperty('current_stage'); expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('reads the network\'s anomaly notice as an exception, in English', () => {
    const value = fixture(); rows(value).at(-1).status = '物流异常提醒';
    const result = normalizeCarrierResult(parseYunda(value, NUMBER));
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Logistics exception notice' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '物流异常提醒', stage: 'exception' });
  });

  it.each(['2026-02-30 18:00:00', '2026-01-03', '2026-01-03 25:00:00', 'unknown', ''])('keeps newest unresolved clock %s without borrowing an older instant', clock => {
    const value = fixture(); rows(value).at(-1).scanTm = clock;
    const result = parseYunda(value, NUMBER);
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]!.time).toBeUndefined(); expect(result.events?.[0]!.provider_time_text).toBe(clock || undefined);
    expect(result.events?.[1]!.time).toBe('2026-01-03T12:00:00+08:00');
  });

  it('keeps return movement active and only sender delivery terminal', () => {
    const value = fixture(); rows(value)[1].trackRecord = '【示例市】退回件扫描';
    const returned = parseYunda(value, NUMBER);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(returned).not.toHaveProperty('delivered_at');
    expect(returned.events?.map(event => event.stage)).toEqual(['returned', 'exception', 'exception', 'exception', 'accepted']);
    expect(returned.events?.slice(0, 4).every(event => event.provider_leg === 'return')).toBe(true);
    for (let step = 0; step < 3; step++) {
      rows(value).pop();
      expect(parseYunda(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    }
  });

  it('reads the label of a parcel sent back and signed for as returned, whatever the station’s sentence says', () => {
    const value = fixture();
    rows(value).push({ ...rows(value).at(-1), scanTm: '2026-01-05 10:00:00', status: '退回签收',
      trackRecord: '【代收点】您的快件已投递，收件人凭取件码在【示例驿站(示例路1号)】领取' });
    const result = parseYunda(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(result.events?.[0]).toMatchObject({ provider_code: '退回签收', stage: 'returned', provider_leg: 'return' });
    for (const field of ['delivered_at', 'signed_by', 'pickup_point', 'pickup_code']) expect(result).not.toHaveProperty(field);
  });

  it('recognizes an explicit sender signature without treating boilerplate return advice as a leg', () => {
    const value = fixture(); rows(value).at(-1).trackRecord = '【示例市】签收人是寄件人';
    expect(parseYunda(value, NUMBER).current_stage).toBe('returned');
    rows(value).at(-1).trackRecord = '【示例市】如需退回请联系派件员';
    expect(parseYunda(value, NUMBER).current_stage).toBe('delivered');
    rows(value).at(-1).trackRecord = 'Contact courier at Private synthetic address';
    expect(parseYunda(value, NUMBER).events?.[0]).not.toHaveProperty('location');
  });

  it('rejects malformed history and bounds output while retaining newest duplicates', () => {
    for (const row of [null, {}, { mailNo: NUMBER, status: '' }]) {
      const value = fixture(); rows(value).push(row);
      expect(() => parseYunda(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const value = fixture(); rows(value).unshift(rows(value).at(-1));
    expect(parseYunda(value, NUMBER).events).toHaveLength(5);
    expect(parseYunda(value, NUMBER).current_stage).toBe('delivered');
    for (let i = 0; i < 110; i++) rows(value).push({ ...rows(value).at(-1), status: `Unknown ${i}` });
    expect(parseYunda(value, NUMBER).events).toHaveLength(100);
    expect(parseYunda(value, NUMBER).last_status_text).toBe('Unknown 109');
    value.data.logistic[NUMBER].gn = Array(1001).fill(rows(value)[0]);
    expect(() => parseYunda(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Yunda bounded verification', () => {
  it('matches a synthetic transparent outline in native coordinates', async () => {
    await expect(solveYundaSlider(challenge().data)).resolves.toEqual({ x: 80, y: 40 });
  });

  it('does not submit a guessed coordinate for a missing or ambiguous gap', async () => {
    const value = challenge().data;
    const big = Buffer.alloc(344 * 152 * 4, 255);
    value.big = await png(big, 344, 152);
    await expect(solveYundaSlider(value)).rejects.toMatchObject({ kind: 'challenge' });
    for (let i = 0; i < big.length; i += 4) big.set([70, 90, 110, 255], i);
    value.big = await png(big, 344, 152);
    await expect(solveYundaSlider(value)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('supports the deployed x=300 boundary but rejects the client-excluded right edge', async () => {
    const value = challenge().data;
    const small = await sharp(Buffer.from(value.small, 'base64')).ensureAlpha().raw().toBuffer();
    const big = Buffer.alloc(344 * 152 * 4);
    const at = async (x: number) => {
      for (let i = 0; i < big.length; i += 4) big.set([70, 90, 110, 255], i);
      for (let row = 0; row < 40; row++) for (let col = 0; col < 40; col++) {
        if (small[(row * 40 + col) * 4 + 3]! > 127) big.set([255, 255, 255, 255], ((row + value.y) * 344 + x + col) * 4);
      }
      return { ...value, big: await png(big, 344, 152) };
    };
    await expect(solveYundaSlider(await at(300))).resolves.toEqual({ x: 300, y: 40 });
    await expect(solveYundaSlider(await at(304))).rejects.toMatchObject({ kind: 'challenge' });
  });

  it.each([null, {}, { y: -1 }, { y: 113 }, { y: 1.5 }, { y: 40, big: 'not-png', small: 'AA==' }])('rejects malformed challenge %s', value => {
    return expect(solveYundaSlider(value)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects changed image geometry, oversized input and cancellation', async () => {
    const value = challenge().data;
    value.small = await png(Buffer.alloc(41 * 40 * 4), 41, 40);
    await expect(solveYundaSlider(value)).rejects.toMatchObject({ kind: 'challenge' });
    value.big = 'A'.repeat(700_001);
    await expect(solveYundaSlider(value)).rejects.toMatchObject({ kind: 'schema' });
    await expect(solveYundaSlider(challenge().data, AbortSignal.abort())).rejects.toThrow();
  });
});

describe('Yunda anonymous retrieval', () => {
  const transport = () => vi.fn<typeof fetch>().mockImplementation(async url => {
    if (String(url).includes('/captcha_type?')) {
      const response = new Response(JSON.stringify({ code: 200, data: 1 }), { headers: { 'Set-Cookie': 'PHPSESSID=synthetic-session; Path=/; Secure' } });
      Object.defineProperty(response, 'url', { value: String(url) }); return response;
    }
    if (String(url).includes('/captcha?')) return new Response(JSON.stringify(challenge()));
    return new Response(JSON.stringify(fixture()));
  });

  it('signs the actual three-request session and validates backend acceptance', async () => {
    const fetcher = transport();
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(instance.id).toBe('yunda'); expect(instance.steps).toEqual(['direct']);
    expect(normalizeYundaNumber('000-0000000001')).toBe(NUMBER);
    await instance.track({ number: NUMBER }); await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(6);
    for (let offset = 0; offset < 6; offset += 3) {
      const [type, captcha, search] = fetcher.mock.calls.slice(offset, offset + 3);
      const parameters = new URL(String(type![0])).searchParams;
      expect(parameters.get('wid')).toBe('22');
      const signed = createHash('md5').update(createHash('sha1').update(parameters.get('randomStr') + '2024YdWeb' + parameters.get('timeStamp')).digest('hex')).digest('hex').toUpperCase();
      expect(parameters.get('signature')).toBe(signed);
      expect(new Headers(type![1]?.headers).has('Cookie')).toBe(false);
      expect(String(captcha![0])).toContain('/index.php/api/order.record/captcha?');
      expect(new Headers(captcha![1]?.headers).get('Cookie')).toBe('PHPSESSID=synthetic-session');
      expect(search![0]).toBe('https://web.yundaex.com/index.php/api/v2.record/search');
      // fetch-cookie implements the original redirect:error policy by asking
      // the injected transport for a manual response before inspecting it.
      expect(search![1]).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'manual' });
      const body = search![1]?.body as FormData;
      expect(Object.fromEntries(body)).toEqual({ ...Object.fromEntries(parameters), x: '80', y: '40', tm: NUMBER });
      expect(new Headers(search![1]?.headers).get('Cookie')).toBe('PHPSESSID=synthetic-session');
      expect(search![1]?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('randomStr')).not.toBe(new URL(String(fetcher.mock.calls[3]![0])).searchParams.get('randomStr'));
  });

  it('recognizes a waybill by its scans or its booking, keeps an empty answer inconclusive and asks nothing about another form', async () => {
    const environment = { recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null };
    await expect(adapter({ ...environment, fetcher: transport() }).recognize!(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ known: true });
    const answers = transport();
    const empty = vi.fn<typeof fetch>().mockImplementation(async (url, init) => String(url).endsWith('/v2.record/search')
      ? new Response(JSON.stringify({ code: 200, data: { order: [], logistic: [] } })) : answers(url, init));
    await expect(adapter({ ...environment, fetcher: empty }).recognize!(NUMBER, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    const booked = vi.fn<typeof fetch>().mockImplementation(async (url, init) => String(url).endsWith('/v2.record/search')
      ? new Response(JSON.stringify({ code: 200, data: { order: { [NUMBER]: { senderName: '' } }, logistic: [] } })) : answers(url, init));
    await expect(adapter({ ...environment, fetcher: booked }).recognize!(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ known: true });
    const unasked = vi.fn<typeof fetch>();
    await expect(adapter({ ...environment, fetcher: unasked }).recognize!('0000000001', { budgetMs: 5000 })).resolves.toEqual({ known: false });
    expect(unasked).not.toHaveBeenCalled();
  });
  it('is asked about fifteen digits first from China and last from elsewhere, and never about thirteen', () => {
    const waybill = '469999999999990';
    expect(detectCarrierMatch(waybill).candidates).toContain('yunda');
    expect(recognitionAskedCarriers(waybill, { countryHint: 'CN' })[0]).toBe('yunda');
    for (const countryHint of [undefined, 'IT', 'FR', 'RU', 'US']) {
      expect(outsideCountryLast(waybill, 'yunda', { countryHint }), String(countryHint)).toBe(true);
    }
    // Another network's fifteen digits: suggested, and asked only from China or once a provider names Yunda.
    for (const other of ['179999999999990', '099999999999990', '892999999999990']) {
      expect(detectCarrierMatch(other).candidates, other).toContain('yunda');
      expect(recognitionCandidates(other, { countryHint: 'CN' }).map(({ carrier }) => carrier), other).toContain('yunda');
      for (const countryHint of [undefined, 'IT']) expect(askedOnlyWhenNamed(other, 'yunda', { countryHint }), other).toBe(true);
      // 17TRACK's name for Yunda leads to it, and Yunda's own lookup, for a parcel filed under it, takes the number.
      expect(universalCarrierHints(['uda International'], other).discovered_carrier, other).toBe('yunda');
      expect(normalizeYundaNumber(other)).toBe(other);
    }
    expect(outsideCountryLast('319999999999990', 'yunda', { countryHint: 'IT' })).toBe(true);
    expect(detectCarrierMatch(NUMBER).candidates).toContain('yunda');
    expect(recognitionCandidates(NUMBER, { countryHint: 'CN' }).map(({ carrier }) => carrier)).not.toContain('yunda');
  });
  it('never follows a session redirect to another site', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: 'https://example.invalid/login' } }));
    await expect(new YundaTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(['123', '7700000000001', '7600000000001', '0000000000001,OTHER'])('rejects unsupported number %s before I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YundaTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stops on unsupported verification, uncertainty or backend rejection with no candidate retry', async () => {
    const unsupported = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ code: 200, data: 2 })));
    await expect(new YundaTracker({ fetcher: unsupported }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(unsupported).toHaveBeenCalledTimes(1);
    const rejected = transport().mockImplementationOnce(async () => new Response(JSON.stringify({ code: 200, data: 1 })))
      .mockImplementationOnce(async () => new Response(JSON.stringify(challenge())))
      .mockImplementationOnce(async () => new Response(JSON.stringify({ code: 401, msg: '验证失败' })));
    await expect(new YundaTracker({ fetcher: rejected }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(rejected).toHaveBeenCalledTimes(3);
  });

  it('refreshes an uncertain image once before making one confident submission', async () => {
    const uncertain = challenge();
    uncertain.data.big = await png(Buffer.alloc(344 * 152 * 4, 255), 344, 152);
    let images = 0;
    const fetcher = transport().mockImplementation(async url => {
      if (String(url).includes('/captcha_type?')) return new Response(JSON.stringify({ code: 200, data: 1 }));
      if (String(url).includes('/captcha?')) return new Response(JSON.stringify(++images === 1 ? uncertain : challenge()));
      return new Response(JSON.stringify(fixture()));
    });
    await expect(new YundaTracker({ fetcher }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/index.php/api/order.record/captcha_type', '/index.php/api/order.record/captcha',
      '/index.php/api/order.record/captcha_type', '/index.php/api/order.record/captcha', '/index.php/api/v2.record/search',
    ]);
    const parameters = fetcher.mock.calls.slice(0, 4).map(([url]) => new URL(String(url)).search);
    expect(new Set(parameters).size).toBe(1);
  });

  it('bounds ambiguity recovery and rechecks the verification type without submitting guesses', async () => {
    const uncertain = challenge();
    uncertain.data.big = await png(Buffer.alloc(344 * 152 * 4, 255), 344, 152);
    for (const nextType of [1, 2]) {
      let types = 0;
      const fetcher = transport().mockImplementation(async url => new Response(JSON.stringify(
        String(url).includes('/captcha_type?') ? { code: 200, data: ++types === 1 ? 1 : nextType } : uncertain)));
      await expect(new YundaTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
      expect(fetcher).toHaveBeenCalledTimes(nextType === 1 ? 4 : 3);
      expect(fetcher.mock.calls.every(([url]) => !String(url).includes('/search'))).toBe(true);
    }
  });

  it.each([[401, 'challenge'], [403, 'challenge'], [404, 'transport'], [410, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s separate from absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new YundaTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
  });

  it('propagates cancellation, fractional deadlines and response limits', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new YundaTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted(); return new Response('{}');
    });
    await expect(new YundaTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new YundaTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
