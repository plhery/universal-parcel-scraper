import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { failureKind } from '../../core/errors/hint.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, STO_SALT, STO_SOURCE, StoTracker } from './adapter.js';
import { normalizeStoNumber, parseSto } from './parser.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { statusMap, stoScan } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '777000000000001';
const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const fixture = () => read('delivered');
const reply = (body: unknown = fixture()) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const instance = (fetcher: typeof fetch) =>
  adapter({ fetcher, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const STAFF = /0571-|0510-|示例操作员|取件码|0-0-0000|00000[1-3]00|"00000[1-3]"/;

describe('STO trace parser', () => {
  it('returns identity-bound scans on China time and the signer', () => {
    const result = normalizeCarrierResult(parseSto(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', timezone: 'Asia/Shanghai',
      last_status_text: 'Delivered', last_update: '2026-01-03T18:00:00+08:00', delivered_at: '2026-01-03T18:00:00+08:00', weight_kg: 1.25 });
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    expect(result.events?.map(event => event.provider_code)).toEqual(['客户签收', '驿站代收', '派件', '到件', '发件', '收件']);
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', location: '示例目的公司, 浙江省示例市', stage_source: 'carrier_map' });
    expect(result.events?.[4]).toMatchObject({ description: 'Departed for 示例转运中心', location: '示例始发公司, 江苏省示例始发市', time: '2026-01-01T22:00:00+08:00' });
    expect(result.events?.every(event => event.provider_leg === undefined && event.time?.endsWith('+08:00'))).toBe(true);
    expect(result.signed_by).toBe('示例收件人');
    expect(result).not.toHaveProperty('pickup_code');
  });

  it("keeps STO's own sentence, with the courier and the station's phone, and leaves staff codes out", () => {
    const result = normalizeCarrierResult(parseSto(fixture(), NUMBER));
    expect(result.events?.map(event => event.original_description)).toEqual([
      '快件已由示例收件人签收，如有疑问请电联快递员：示例快递员，电话：13000000000',
      '快件已到达示例驿站，地址：示例路1号，电话：13000000001',
      '快件正在派送中，派件员：示例快递员，电话：13000000000',
      '快件已到达示例转运中心', '快件已从示例始发公司发出，下一站示例转运中心',
      '示例始发公司的收件员示例揽收员（13000000003）已收件']);
    expect(JSON.stringify(result)).not.toMatch(STAFF);
    const bare = fixture();
    for (const scan of bare.data) delete scan.memo;
    expect(parseSto(bare, NUMBER).events?.every(event => !('original_description' in event))).toBe(true);
  });

  it('names the courier of a round and their phone', () => {
    const value = fixture();
    const round = (change: object) => {
      value.data[2] = { ...fixture().data[2], ...change };
      return parseSto(value, NUMBER).events?.[2]!.description;
    };
    expect(round({})).toBe('Out for delivery (示例快递员, 13000000000)');
    expect(round({ bizEmpName: '' })).toBe('Out for delivery (13000000000)');
    expect(round({ bizEmpPhone: '-' })).toBe('Out for delivery (示例快递员)');
    expect(round({ bizEmpName: '-', bizEmpPhone: null })).toBe('Out for delivery');
    expect(statusMap.stage('派件', 'out for delivery')).toBe('out_for_delivery');
  });

  it('gives the courier of the newest round and their phone to the owner alone', () => {
    const value = fixture();
    const result = normalizeCarrierResult(parseSto(value, NUMBER));
    expect(result).toMatchObject({ courier_name: '示例快递员', courier_phone: '13000000000' });
    expect(viewerText(result)).not.toMatch(/示例快递员|13000000000/);
    const round = fixture().data[2];
    value.data.splice(2, 0, { ...round, opTime: '2026-01-03 10:00:00', bizEmpName: '示例乙', bizEmpPhone: '' });
    expect(parseSto(value, NUMBER)).toMatchObject({ courier_name: '示例乙' });
    expect(parseSto(value, NUMBER)).not.toHaveProperty('courier_phone');
    value.data[2].bizEmpName = '-';
    expect(parseSto(value, NUMBER)).toMatchObject({ courier_name: '示例快递员', courier_phone: '13000000000' });
    // On its way back, the round that failed is over.
    expect(parseSto({ ...fixture(), data: [{ ...round, scanType: '退回件', opTime: '2026-01-04 10:00:00' }, ...fixture().data.slice(2)] }, NUMBER)).not.toHaveProperty('courier_name');
    // Nor is it with that courier once it is back at a site.
    expect(parseSto({ ...fixture(), data: [{ ...round, scanType: '到件', opTime: '2026-01-04 10:00:00' }, ...fixture().data.slice(2)] }, NUMBER)).not.toHaveProperty('courier_name');
  });

  it("reads a partner carrier's round as out for delivery", () => {
    const value = fixture();
    value.data = value.data.slice(2);
    Object.assign(value.data[0], { scanType: '第三方代派', memo: '【示例网点】小件员【示例快递员】正在为您派件，联系电话【13000000000】' });
    const result = normalizeCarrierResult(parseSto(value, NUMBER));
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(result.events?.[0]).toMatchObject({ stage: 'out_for_delivery', description: 'Out for delivery with a partner carrier (示例快递员, 13000000000)' });
    expect(statusMap.stage('第三方代派', normalizeStatusWording(result.events![0]!.description!))).toBe('out_for_delivery');
  });

  it('gives the station that holds the parcel, and keeps it once collected', () => {
    const value = fixture();
    expect(normalizeCarrierResult(parseSto(value, NUMBER)).pickup_point).toBe('示例驿站\n示例路1号');
    value.data[1].memo = '您的包裹已存放至【示例驿站】，取件地址：【示例路1号，2栋】，如有取件码问题，请联系：站点【示例网点】';
    expect(parseSto(value, NUMBER).pickup_point).toBe('示例驿站\n示例路1号，2栋');
    for (const [memo, point] of [
      ['[驿站]您的包裹已存放至【示例驿站】，记得来【示例镇示例路1号】取它回家！如有问题请联系：示例驿站', '示例驿站\n示例镇示例路1号'],
      ['您的包裹已放入示例超市，请您尽快前往示例村示例超市领取您的包裹，如有疑问请联系：13000000000', '示例超市\n示例村示例超市'],
      ['快件已由示例驿站代收，请及时取件', '示例驿站'],
      ['【驿站】您的包裹已存放至【 示例驿站 】，取件地址【示例路1号，2栋，营业时间08:00-21:00】，如有取件码问题，请联系：站点【13000000000】', '示例驿站\n示例路1号，2栋'],
      ['您的快件已存放至【示例驿站】【示例路1号】，请您及时取件，如有取件码问题，请联系站点：13000000000', '示例驿站\n示例路1号'],
      // A second bracket that holds the code, the hours or a phone, and an address that goes on with them.
      ['您的快件已存放至【示例驿站】【取件码：1-2-3003】，请您及时取件', '示例驿站'],
      ['您的快件已存放至【示例驿站】【营业时间08:00-21:00】，请您及时取件', '示例驿站'],
      ['您的快件已存放至【示例驿站】【0571-00000000】，请您及时取件', '示例驿站'],
      ['您的快件已存放至【示例驿站】【凭取货码：1-2-3003】，请您及时取件', '示例驿站'],
      ['您的快件已存放至【示例驿站】（取件码：1-2-3003），请您及时取件', '示例驿站'],
      ['您的快件已存放至【示例驿站】【请凭取件号1-2-3003】，请您及时取件', '示例驿站'],
      ['您的快件已存放至【示例驿站】【示例路1号；08:00-21:00】，请您及时取件', '示例驿站\n示例路1号'],
      ['您的快件已存放至【家门口】【示例路1号】，如有疑问请联系13000000000', undefined],
      ['您的快件已存放至【示例驿站】【示例路1号 营业时间08:00-21:00】，请您及时取件', '示例驿站\n示例路1号'],
      ['您的快件已存放至【示例驿站】，取件地址：【示例路1号（营业时间08:00-21:00）】，请您及时取件', '示例驿站\n示例路1号'],
      ['快件已到达[示例驿站]示例路1号 08:00-21:00，请及时取件', '示例驿站\n示例路1号'],
      ['快件已到达[示例驿站]示例园12号，请您及时取件，如有取件码问题，请联系站点：13000000000', '示例驿站\n示例园12号'],
      ['快件已被【示例路示例公司1号柜】代收，请及时取件。有问题请联系13000000000', '示例路示例公司1号柜'],
      ['快件已被【邻居】代收，请及时取件', undefined],
      ['快件已由邻居代收，请及时取件', undefined],
      ['快件已暂存至示例小区3号楼店菜鸟驿站，如有疑问请联系13000000000，如有取件码问题或找不到包裹等问题，请联系：快递员【示例快递员，13000000000】', '示例小区3号楼店菜鸟驿站'],
      ['快件已暂存至门口，如有疑问请联系13000000000', undefined],
      // Left at the recipient's own door, and at a station, a parcel locker or a guard's room by a gate.
      ['快件已暂存至示例小区3栋2单元501室门口鞋柜，如有疑问请联系13000000000', undefined],
      ['快件已暂存至门口消防柜，如有疑问请联系13000000000', undefined],
      ['快件已暂存至【示例小区3栋2单元501室】，如有疑问请联系13000000000', undefined],
      ['快件已存放至【家门口】，如有疑问请联系13000000000', undefined],
      ['快件已暂存至【示例小区门口驿站】，如有疑问请联系13000000000', '示例小区门口驿站'],
      ['快件已暂存至【示例小区收发室】，如有疑问请联系13000000000', '示例小区收发室'],
      ['快件已暂存至示例小区门口快递柜，如有疑问请联系13000000000', '示例小区门口快递柜'],
    ] as const) {
      value.data[1].memo = memo;
      expect(parseSto(value, NUMBER).pickup_point, memo).toBe(point);
    }
    // A locker's memo gives no address: the scan's employee field names where it stands.
    const locker = { ...value.data[1], scanType: '柜机代收', memo: '【自提柜】您的包裹已存放至【 示例智能柜 】，如有取件码问题或找不到包裹等问题，请联系：快递员【示例快递员】' };
    value.data[1] = { ...locker, bizEmpName: '示例市示例花园门卫室旁示例柜' };
    expect(parseSto(value, NUMBER).pickup_point).toBe('示例智能柜\n示例市示例花园门卫室旁示例柜');
    value.data[1] = { ...locker, bizEmpName: '示例快递员' };
    expect(parseSto(value, NUMBER).pickup_point).toBe('示例智能柜');
    value.data[1] = { ...fixture().data[1], memo: '快件已到达示例驿站' };
    expect(parseSto(value, NUMBER)).not.toHaveProperty('pickup_point');
    // Sent on from the station before its delivery, it was not collected there.
    const [signed, station, ...before] = fixture().data;
    for (const scanType of ['到件', '留仓件', '改地址件']) {
      value.data = [signed, { ...before.at(-1), scanType, opTime: '2026-01-03 14:00:00', memo: '快件已到达示例网点' }, station, ...before];
      const sentOn = normalizeCarrierResult(parseSto(value, NUMBER));
      expect(sentOn.events!.slice(0, 3).map(({ stage }) => stage), scanType).toEqual(['delivered', 'in_transit', 'ready_for_pickup']);
      expect(sentOn, scanType).not.toHaveProperty('pickup_point');
    }
    value.data = fixture().data.slice(2);
    expect(parseSto(value, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it('gives the hours of the station a parcel waits at', () => {
    const collected = fixture(), waiting = fixture();
    waiting.data = waiting.data.slice(1);
    const hours = (memo: string, value = waiting) => {
      value.data.find(({ scanType }: { scanType: string }) => scanType === '驿站代收').memo = memo;
      return normalizeCarrierResult(parseSto(value, NUMBER)).pickup_hours;
    };
    const station = '您的包裹已存放至【示例驿站】，取件地址', day = [['08:30', '20:30']];
    expect(hours(`${station}【示例路1号，营业时间08:30-20:30】`)).toEqual({ time_zone: 'Asia/Shanghai',
      read_at: parseSto(waiting, NUMBER).events![0]!.time, week: Array.from({ length: 7 }, () => day) });
    expect(hours(`${station}：【示例路1号】，投诉电话【0571-00000000】，营业时间【08:30-20:30】`)?.week?.[6]).toEqual(day);
    // Hours that can't be read, a parted day read by half, or a parcel already collected.
    expect(hours(`${station}【示例路1号，营业时间全天】`)).toBeUndefined();
    for (const written of ['08:30-12:00，14:00-20:30', '08:30-12:00/14:00-20:30', '08:30-12:00和14:00-20:30', '08:30-12:00，下午14:00-20:30', '08:30-12:00，下午2点-8点',
      '08:30-20:30，周日休息', '08:30-20:30（节假日除外）', '08:30-20:30（法定节日除外）', '08:30-20:30，全年无休，春节除外',
      '08:30-20:30，礼拜天关门', '08:30-12:00，1400-2000', '08:30-20:30，中午12时至14时不营业',
      '08:30-20:30，元旦关门', '08:30-20:30，1月1日停业', '08:30-20:30，每月1号盘点',
      '08:30-20:30，腊月廿八起不开门', '08:30-20:30，初一至初六不开', '08:30-20:30，大年三十停止营业', '08:30-20:30，隔日营业', '08:30-20:30，12月28日前营业']) expect(hours(`${station}【示例路1号，营业时间${written}】`), written).toBeUndefined();
    for (const memo of ['周一至周五营业时间08:30-20:30】', '周日休息，营业时间08:30-20:30】', '营业时间08:30-20:30】。周日休息', '营业时间08:30-12:00】，营业时间【14:00-20:30】',
      '上午营业时间08:30-12:00】']) expect(hours(`${station}【示例路1号，${memo}`), memo).toBeUndefined();
    for (const memo of ['营业时间08:30-20:30（全年无休）】', '营业时间08:30-20:30】，示例休闲超市，站点1：13000000000',
      '营业时间08:30-20:30】，请于12月28日前取件', '营业时间08:30-20:30】，示例五一路店']) expect(hours(`${station}【示例路1号，${memo}`)?.week?.[6], memo).toEqual(day);
    expect(hours(`${station}【示例路1号，营业时间08:30-20:30】`, collected)).toBeUndefined();
  });

  it('reads the pickup code of a parcel waiting at a station', () => {
    const waiting = fixture();
    waiting.data = waiting.data.slice(1);
    const result = normalizeCarrierResult(parseSto(waiting, NUMBER));
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_code: '0-0-0000', pickup_point: '示例驿站\n示例路1号' });
    expect(result).not.toHaveProperty('signed_by');
  });

  it('accepts current and older waybill lengths and rejects other forms', () => {
    expect(normalizeStoNumber(' 777-000-000-000-001 ')).toBe(NUMBER);
    for (const number of ['000000000001', '0000000000001']) expect(normalizeStoNumber(number)).toBe(number);
    for (const number of ['77700000000001', '7770000000000011', 'STO000000000001', '123']) {
      expect(() => normalizeStoNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks recognition only about current waybills', () => {
    const asked = (number: string) => recognitionCandidates(number, { hint: 'sto' }).map(({ carrier }) => carrier);
    expect(detectCarrierMatch('000000000001').candidates).toContain('sto');
    expect(asked('000000000001')).not.toContain('sto');
    expect(asked(NUMBER)[0]).toBe('sto');
  });

  it('treats an empty trace as not found and a refused signature as a challenge', () => {
    expect(() => parseSto(read('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSto(read('verify-fail'), NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseSto({ ...read('verify-fail'), errorCode: 'VERIFY_MISSING' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseSto({ success: false, errorCode: 'SYSTEM_ERROR' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'STO returned the error SYSTEM_ERROR' }));
    expect(() => parseSto({ success: false, errorCode: '示例 13000000000' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'STO returned an inconclusive error' }));
  });

  it.each([null, [], {}, { success: 'true', data: [] }, { success: true }, { success: true, data: {} }])('rejects the malformed envelope %j', value => {
    expect(() => parseSto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['wrong', 'missing', 'mixed', 'not-a-record', 'no-type'])('rejects %s scan evidence', mode => {
    const value = fixture();
    if (mode === 'wrong') for (const scan of value.data) scan.waybillNo = '777000000000002';
    if (mode === 'missing') delete value.data[0].waybillNo;
    if (mode === 'mixed') value.data[3].waybillNo = '777000000000002';
    if (mode === 'not-a-record') value.data.push(null);
    if (mode === 'no-type') value.data[2].scanType = '';
    expect(() => parseSto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('places each scan by its facility, province and city', () => {
    const value = fixture();
    Object.assign(value.data[0], { opOrgProvinceName: '上海市', opOrgCityName: '上海市', opOrgName: '示例公司' });
    Object.assign(value.data[1], { opOrgProvinceName: '', opOrgCityName: '', opOrgName: '示例公司' });
    Object.assign(value.data[2], { opOrgProvinceName: '浙江省', opOrgCityName: '示例市', opOrgName: '' });
    delete value.data[3].opOrgProvinceName;
    delete value.data[3].opOrgName;
    expect(parseSto(value, NUMBER).events?.slice(0, 4).map(event => event.location))
      .toEqual(['示例公司, 上海市', '示例公司', '浙江省示例市', '示例市']);
    // A city that is its own province is named once, though STO writes the two apart.
    value.data[0].opOrgProvinceName = '上海';
    expect(parseSto(value, NUMBER).events?.[0]?.location).toBe('示例公司, 上海市');
  });

  it('keeps the newest weight a scan measured', () => {
    const value = fixture();
    value.data[0].weight = '0.0';
    value.data[2].weight = 'about 2';
    expect(parseSto(value, NUMBER).weight_kg).toBe(1.25);
    value.data[3].weight = 0;
    expect(parseSto(value, NUMBER).weight_kg).toBe(1.2);
    value.data[1].weight = 0.75;
    expect(parseSto(value, NUMBER).weight_kg).toBe(0.75);
    for (const scan of value.data) delete scan.weight;
    expect(parseSto(value, NUMBER)).not.toHaveProperty('weight_kg');
  });

  it('declares the stage the parser gives every scan, on the way out and back', () => {
    const value = fixture();
    const back = fixture();
    back.data.splice(3, 0, { ...back.data[3], scanType: '退回件', opTime: '2026-01-02 22:00:00' });
    for (const events of [parseSto(value, NUMBER).events!, parseSto(back, NUMBER).events!]) {
      for (const event of events) {
        expect(statusMap.stage(event.provider_code!, normalizeStatusWording(event.description!)), event.description).toBe(event.stage);
      }
    }
  });

  it('keeps an unknown scan type unmapped with its own label', () => {
    const value = fixture();
    value.data.unshift({ ...value.data[0], scanType: '快件取出', opTime: '2026-01-04 10:00:00' });
    const result = parseSto(value, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: '快件取出', last_update: '2026-01-04T10:00:00+08:00' });
    expect(result.current_stage).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ provider_code: '快件取出', description: '快件取出' });
    expect(result.events?.[0]!.stage).toBeUndefined();
  });

  it('reads the scan types STO documents for problems, lockers and collection points', () => {
    const value = fixture();
    for (const [scanType, stage] of [['问题件', 'exception'], ['派件入柜', 'ready_for_pickup'], ['第三方代收', 'ready_for_pickup']] as const) {
      value.data[0] = { ...value.data[0], scanType };
      const result = parseSto(value, NUMBER);
      expect(result.current_stage, scanType).toBe(stage);
      expect(result.delivered_at, scanType).toBeUndefined();
    }
  });

  it('puts delivery-side scans after a return scan on the way back to the sender', () => {
    const value = fixture();
    value.data.splice(3, 0, { ...value.data[3], scanType: '退回件', opTime: '2026-01-02 22:00:00' });
    const result = parseSto(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.slice(0, 4).map(event => [event.stage, event.description])).toEqual([
      ['returned', 'Returned to the sender'], ['exception', 'In a parcel locker or station on its way back'],
      ['exception', 'Out for delivery back to the sender'], ['exception', 'Return to the sender started']]);
    expect(result.events?.[3]).toMatchObject({ provider_code: '退回件', stage_source: 'carrier_map' });
    expect(result).not.toHaveProperty('pickup_point');
    expect(result.events?.slice(0, 4).every(event => event.provider_leg === 'return')).toBe(true);
    expect(result.events?.slice(4).every(event => event.provider_leg === undefined)).toBe(true);
  });

  it('reads a newest return scan as an exception', () => {
    const value = fixture();
    value.data.splice(0, 2, { ...value.data[2], scanType: '退回件', opTime: '2026-01-03 20:00:00' });
    const result = normalizeCarrierResult(parseSto(value, NUMBER));
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map',
      last_status_text: 'Return to the sender started', last_update: '2026-01-03T20:00:00+08:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ provider_code: '退回件', stage: 'exception', stage_source: 'carrier_map', provider_leg: 'return' });
  });

  it.each(['2026-02-30 18:00:00', '2026-01-03', '2026-01-03 25:00:00', 'unknown', ''])('keeps the clock %s unresolved without borrowing an older scan instant', clock => {
    const value = fixture();
    value.data[0].opTime = clock;
    const result = parseSto(value, NUMBER);
    expect(result.last_update).toBeNull();
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(result.events?.[0]!.provider_time_text).toBe(clock || undefined);
    expect(result.events?.[1]!.time).toBe('2026-01-03T12:00:00+08:00');
  });

  it('drops exact repeats and bounds the history and the reply', () => {
    const value = fixture();
    value.data.push({ ...value.data[5] });
    expect(parseSto(value, NUMBER).events).toHaveLength(6);
    value.data = Array.from({ length: 120 }, (_, i) => ({ ...fixture().data[3], opOrgName: `示例中心${i}` }));
    const bounded = parseSto(value, NUMBER);
    expect(bounded.events).toHaveLength(100);
    expect(bounded.events?.[0]!.location).toBe('示例中心0, 浙江省示例市');
    value.data = Array.from({ length: 501 }, () => fixture().data[3]);
    expect(() => parseSto(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('classifies every recorded STO wording', () => {
    // Two entries are the parser's own lines, which name the next facility or the courier after the scan type's wording.
    const lines: Record<string, string> = { 'Departed for …': '发件', 'Out for delivery (…)': '派件' };
    for (const entry of statuses.entries) {
      const type = lines[entry.wording];
      expect(type ? statusMap.stage(type, normalizeStatusWording(entry.wording)) : stoScan(entry.wording)?.stage, entry.wording).toBe(entry.stage);
    }
  });

  it('backs the declared capabilities with synthetic history', () => {
    const capabilities = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities as string[];
    const result = finishAdapterAnswer('sto', parseSto(fixture(), NUMBER));
    const supported: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some(event => event.location)),
      delivered_at: Boolean(result.delivered_at), provider_code: Boolean(result.events?.every(event => event.provider_code)),
      weight: Boolean(result.weight_kg), courier_name: Boolean(result.courier_name), courier_phone: Boolean(result.courier_phone),
        destination_country: result.destination_country === 'CN' };
    for (const capability of capabilities) expect(supported[capability], capability).toBe(true);
  });
});

describe('STO signed retrieval', () => {
  it('signs each request with the source, a millisecond clock and the included salt', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply());
    const adapterInstance = instance(fetcher);
    expect(adapterInstance).toMatchObject({ id: 'sto', steps: ['direct', 'retry'], recordsSteps: true });
    const before = Date.now();
    await adapterInstance.track({ number: '777 0000 0000 0001' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`https://customerservice-onlinemessageapi.sto.cn/interactive/getExternalTrace/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'error' });
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    const timestamp = headers.get('timestamp')!;
    expect(timestamp).toMatch(/^\d{13}$/);
    expect(Number(timestamp)).toBeGreaterThanOrEqual(before);
    expect(headers.get('source')).toBe(STO_SOURCE);
    expect(headers.get('safeToken')).toBe(createHash('md5').update(STO_SOURCE + timestamp + STO_SALT).digest('hex'));
    expect(headers.get('User-Agent')).toBe('SyntheticHost/1.0');
    expect(headers.has('Cookie')).toBe(false);
  });

  it('sends a read that failed to reach STO once more, signed anew, and leaves an HTTP refusal alone', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(async () => reply());
    await expect(instance(flaky).track({ number: NUMBER }, { budgetMs: 5000 })).resolves.toMatchObject({ events: expect.any(Array) });
    expect(flaky).toHaveBeenCalledTimes(2);
    expect(new Headers(flaky.mock.calls[1]![1]?.headers).get('safeToken')).toMatch(/^[0-9a-f]{32}$/);
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status: 500 }));
    await expect(instance(refused).track({ number: NUMBER }, { budgetMs: 5000 })).rejects.toThrow();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('gives the first read most of a three-second recognition, which a reply from China can take', async () => {
    const clock = fakeBudgetClock();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(reply()), 1_700);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
    }));
    await expect(clock.settle(instance(slow).track({ number: NUMBER }, { budgetMs: 3_000 }))).resolves.toMatchObject({ events: expect.any(Array) });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('recognizes a known waybill and a positively unknown one', async () => {
    const known = vi.fn<typeof fetch>().mockImplementation(async () => reply());
    await expect(instance(known).recognize!(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-01-03T10:00:00.000Z', finished: true });
    const unknown = vi.fn<typeof fetch>().mockImplementation(async () => reply(read('not-found')));
    await expect(instance(unknown).recognize!(NUMBER)).resolves.toMatchObject({ known: false });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['ABC000000000001', '77700000000001', '123']) {
      await expect(instance(unused).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(unused).not.toHaveBeenCalled();
    // An older twelve-digit waybill is asked about like a current one.
    const older = vi.fn<typeof fetch>().mockImplementation(async () => reply(read('not-found')));
    await expect(instance(older).recognize!('000000000001')).resolves.toMatchObject({ known: false });
    expect(older).toHaveBeenCalledTimes(1);
    expect(older.mock.calls[0]![0]).toMatch(/\/000000000001$/);
    const refused = vi.fn<typeof fetch>().mockImplementation(async () => reply(read('verify-fail')));
    await expect(instance(refused).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it.each(['123', `${NUMBER},777000000000002`, `${NUMBER}/../x`])('rejects invalid input %s before I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new StoTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page and a broken body as a challenge and a schema failure', async () => {
    const html = vi.fn<typeof fetch>().mockResolvedValue(new Response('\n<!DOCTYPE html><html><body>blocked</body></html>', { headers: { 'Content-Type': 'text/html' } }));
    await expect(new StoTracker({ fetcher: html }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    const broken = vi.fn<typeof fetch>().mockResolvedValue(reply('{"success":true,'));
    const error: unknown = await new StoTracker({ fetcher: broken }).fetch(NUMBER).catch(caught => caught);
    expect(failureKind(error)).toBe('schema');
  });

  it.each([[401, 'challenge'], [403, 'challenge'], [404, 'transport'], [410, 'transport'], [429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']])('keeps endpoint HTTP %s separate from parcel absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new StoTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
  });

  it('keeps the wait a rate limit asks for', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Too many requests', { status: 429, headers: { 'Retry-After': '120' } }));
    await expect(new StoTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120_000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('propagates cancellation, fractional deadlines and streaming limits', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new StoTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted(); return reply();
    });
    await expect(new StoTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toThrow();
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new StoTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
