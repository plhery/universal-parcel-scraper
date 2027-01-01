import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { scanTemplate } from '../../core/status/templates.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { chinaPostDescription, checkChinaPostGate, normalizeChinaPostNumber, parseChinaPostTraces } from './parser.js';
import { chinaPostCountry, statusMap } from './status.js';

const NUMBER = 'LZ123456785CN';
type Mail = Record<string, unknown>;
interface Payload { code: string; msg: string; info: { mail: Mail } }
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Payload;
const scans = (mail: Mail) => mail.mailInfos as Record<string, unknown>[];
const scan = (mail: Mail, index: number) => scans(mail)[index]!;
// A wall clock with its instant on China's clock.
const china = (local: string) => ({ local_time: local, time: `${local}+08:00`, time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' });
const edit = (name: string, change: (mail: Mail) => void) => {
  const payload = fixture(name);
  change(payload.info.mail);
  return payload;
};

describe('China Post number scope', () => {
  it('accepts S10 numbers issued in China, ZS, ZC, ZA, PH, XA or NE numbers and domestic waybills starting 98 only', () => {
    expect(normalizeChinaPostNumber(' lz 123 456 785 cn ')).toBe(NUMBER);
    expect(normalizeChinaPostNumber('zs 0000 0000 001')).toBe('ZS00000000001');
    expect(normalizeChinaPostNumber('zc 0000 0000 001')).toBe('ZC00000000001');
    expect(normalizeChinaPostNumber('za 0000 0000 001')).toBe('ZA00000000001');
    expect(normalizeChinaPostNumber('ph 0000 0000 001')).toBe('PH00000000001');
    expect(normalizeChinaPostNumber('xa 0000 0000 001')).toBe('XA00000000001');
    expect(normalizeChinaPostNumber('ne 0000 0000 001')).toBe('NE00000000001');
    expect(normalizeChinaPostNumber('98 9999 9999 980')).toBe('9899999999980');
    expect(normalizeChinaPostNumber('bz 999 999 995 us')).toBe('BZ999999995US');
    for (const number of ['LZ123456780CN', 'BZ999999996US', '1100000000000', '9700000000000', '980000000000', '98000000000000', 'LZ12345678CN',
      'ZS0000000001', 'ZS000000000001', 'ZC0000000001', 'ZC000000000001', 'ZA0000000001', 'ZA000000000001', 'ZT00000000001', 'ZB00000000001',
      'XA0000000001', 'XA000000000001', 'XB00000000001', 'NE0000000001', 'NF00000000001']) {
      expect(() => normalizeChinaPostNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('China Post trace projection', () => {
  it("returns the newest scans first, the destination post's on its wall clock, dates the acceptance and flags the truncated history", () => {
    const result = normalizeCarrierResult(parseChinaPostTraces(fixture('delivered'), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-09-01T15:25:00',
      destination_country: 'US', history_truncated: true });
    expect(result.events).toEqual([
      { local_time: '2026-09-01T15:25:00', description: 'Delivered', location: 'United States', provider_code: '463', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-09-01T10:10:00', description: 'Out for delivery', location: 'United States', provider_code: '462', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2026-09-01T08:10:00', description: 'Arrived at the delivery office', location: 'United States', provider_code: '461', stage: 'in_transit', stage_source: 'carrier_map' },
      { ...china('2026-08-14T16:13:38'), description: 'Accepted', location: '示例市揽投部', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result.timezone).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it('keeps export customs scans and leaves a complete history unflagged', () => {
    const result = parseChinaPostTraces(fixture('customs'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', destination_country: 'NZ', last_status_text: 'Held by export customs for inspection' });
    expect(result.history_truncated).toBeUndefined();
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['EXB', 'customs'], ['EXA', 'customs'], ['954', 'in_transit']]);
    expect(result.events?.[2]).toMatchObject({ description: 'Arrival', location: '示例市国际互换局' });
  });

  it('reads the status before courier contacts and signers, and keeps the whole text beside it', () => {
    const result = parseChinaPostTraces(fixture('returned'), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned', destination_country: 'IN' });
    expect(result.events?.map((event) => event.description)).toEqual(['Returned', 'Out for delivery', 'Arrival', 'Accepted']);
    expect(result.events?.map((event) => event.stage)).toEqual(['returned', 'out_for_delivery', 'in_transit', 'accepted']);
    expect(result.events?.[0]?.original_description).toBe(scan(fixture('returned').info.mail, 2).operation);
    // The sender's own signature on a return is no delivery's.
    expect(result).not.toHaveProperty('signed_by');
  });

  it('names who took a delivered parcel and where one waits', () => {
    const newest = (code: string, stateDesc: string, operation: string) => parseChinaPostTraces(edit('delivered', (mail) => {
      Object.assign(scan(mail, 2), { operationCode: code, stateDesc, operation });
    }), NUMBER);
    expect(newest('704', '已签收', '您的邮件已签收，签收人：示例，投递员：示例，电话：10000000000')).toMatchObject({ signed_by: '示例', last_status_text: 'Delivered' });
    expect(newest('747', '待取件', '您的邮件已投递至【示例超市】，请凭取件码领取')).toMatchObject({ pickup_point: '示例超市' });
    const left = newest('704', '已投至', '您的快件已投至【家门口】，如有疑问请电联快递员【示例，电话:10000000000】');
    expect(left).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', delivery_note: '家门口' });
    expect(viewerText(left)).not.toContain('家门口');
    expect(left).not.toHaveProperty('signed_by');
    // Left at a station or in a locker, it waits there, whatever the label says.
    for (const place of ['示例驿站', '丰巢快递柜']) {
      const waiting = newest('704', '已投至', `您的快件已投至【${place}】，如有疑问请电联快递员【示例，电话:10000000000】`);
      expect(waiting, place).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', pickup_point: place });
      expect(waiting.last_status_text, place).not.toBe('Delivered');
      expect(waiting).not.toHaveProperty('delivery_note');
    }
    const kept = newest('704', '已代收', '您的邮件已代收【示例邮站签收】，如有疑问请电联快递员【示例，电话:10000000000】');
    expect(kept).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', last_status_text: "Received on the recipient's behalf", pickup_point: '示例邮站' });
    expect(kept).not.toHaveProperty('signed_by');
    expect(newest('704', '已签收', '您的邮件已签收【本人】')).not.toHaveProperty('delivery_note');
    const history = (...steps: ReadonlyArray<readonly [string, string, string]>) => parseChinaPostTraces(edit('delivered', (mail) => {
      const base = scan(mail, 2);
      mail.mailInfos = steps.map(([operationCode, stateDesc, operation], index) => ({ ...base, operationCode, stateDesc, operation, time: `2026-09-0${1 + index} 09:00:00` }));
    }), NUMBER);
    const waits = ['747', '待取件', '您的邮件已投递至【示例超市】，请凭取件码领取'] as const;
    const taken = ['704', '已签收', '您的邮件已签收，签收人：王示例'] as const;
    const collected = history(waits, taken);
    expect(collected).toMatchObject({ current_stage: 'delivered', signed_by: '王示例', pickup_point: '示例超市' });
    expect(viewerText(collected)).not.toContain('王示例');
    for (const next of [['711', '已退回', '邮件已退回'], ['305', '运送中', '邮件离开【示例营业部】，正在发往【示例中心】']] as const) {
      const left = history(waits, taken, next);
      expect(left.events?.[1]).toMatchObject({ stage: 'delivered' });
      expect(left).not.toHaveProperty('signed_by');
      expect(left).not.toHaveProperty('pickup_point');
    }
  });

  it("names the product, the recipient's town and the courier of the round", () => {
    expect(parseChinaPostTraces(fixture('delivered'), NUMBER)).toMatchObject({ service_name: 'e邮宝' });
    const reply = (arrivalCity: string, country = '丹麦') => parseChinaPostTraces(edit('delivered', (mail) => {
      mail.receiverCountryName = country;
      scan(mail, 0).arrivalCity = 'Older Town';
      scan(mail, 1).arrivalCity = arrivalCity;
      scan(mail, 2).arrivalCity = '';
    }), NUMBER);
    const town = (...of: Parameters<typeof reply>) => reply(...of).receiver_address;
    expect(town('Example RegionExample Town')).toBe('Example Town, Example Region');
    expect(town('SerbiaExample Town', '塞尔维亚')).toBe('Example Town');
    expect(town('Exampleton')).toBe('Exampleton');
    for (const unread of ['示例市', 'EXAMPLE REGIONEXAMPLE TOWN', '']) expect(town(unread)).toBe('Older Town');
    expect(viewerText(reply('Example RegionExample Town'))).not.toMatch(/Example (?:Region|Town)/);
    const round = (codes: readonly string[], number = 'ZS00000000001') => parseChinaPostTraces(edit('returned', (mail) => {
      mail.mailNo = number;
      const base = scan(mail, 1);
      mail.mailInfos = codes.map((operationCode, index) => ({ ...base, operationCode, time: `2026-09-0${1 + index} 09:00:00`,
        operation: '邮件正在派送中，如有疑问请电联快递员【张示例，电话:13800000000】或揽投部【电话:10000000000】，服务热线11183。' }));
    }), number);
    const courier = round(['702']);
    expect(courier).toMatchObject({ courier_name: '张示例', courier_phone: '13800000000' });
    expect(viewerText(courier)).not.toMatch(/张示例|13800000000/);
    // An item sent abroad has a round in China only on its way back to its sender.
    expect(round(['702'], NUMBER)).not.toHaveProperty('courier_name');
    expect(round(['711', '702'])).not.toHaveProperty('courier_name');
  });

  it('reads no map, photo or staff field', () => {
    for (const name of ['delivered', 'returned', 'customs']) {
      const result = parseChinaPostTraces(fixture(name), NUMBER);
      const text = JSON.stringify({ ...result, events: result.events?.map((event) => ({ ...event, original_description: '' })) });
      expect(text).not.toMatch(/PRIVATE|10000000000|11183|0\.00000|example\.invalid|电话|快递员|签收【/);
      expect(Object.keys(result).sort()).toEqual(expect.arrayContaining(['events', 'last_status_text', 'status']));
      for (const event of result.events ?? []) {
        expect(Object.keys(event).every((key) => ['local_time', 'time', 'time_zone', 'time_zone_basis', 'description', 'location', 'provider_code', 'stage', 'stage_source', 'original_description'].includes(key))).toBe(true);
      }
    }
  });

  it('binds the record to the requested number', () => {
    expect(() => parseChinaPostTraces(edit('delivered', (mail) => { mail.mailNo = 'LZ000000005CN'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema', message: expect.stringContaining('different shipment') }));
    expect(() => parseChinaPostTraces(edit('delivered', (mail) => { delete mail.mailNo; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseChinaPostTraces(edit('delivered', (mail) => { mail.mailNo = NUMBER.toLowerCase(); }), NUMBER).events).toHaveLength(4);
  });

  it('keeps an empty record inconclusive and rejects malformed ones', () => {
    // The item's own record without a scan is one China Post lists.
    expect(() => parseChinaPostTraces(edit('delivered', (mail) => { mail.mailInfos = []; }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate', reason: 'listed' }));
    // The app shows "no logistics information" for these shapes.
    for (const info of [null, { mail: null }, { mail: '' }, { mail: {} }]) {
      expect(() => parseChinaPostTraces({ code: '000000', msg: 'SUCCESS', info }, NUMBER))
        .toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate', message: expect.stringContaining('no tracking information') }));
    }
    for (const info of [{}, 'mail', 3, { mail: 'record' }, { mail: 3 }, { mail: [] }, { mail: { mailNo: '' } }]) {
      expect(() => parseChinaPostTraces({ code: '000000', msg: 'SUCCESS', info }, NUMBER), JSON.stringify(info)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseChinaPostTraces({ code: '000000', msg: 'SUCCESS' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const change of [
      (mail: Mail) => { mail.mailInfos = null; },
      (mail: Mail) => { mail.mailInfos = Array.from({ length: 501 }, () => scan(mail, 0)); },
      (mail: Mail) => { (mail.mailInfos as unknown[])[2] = 'scan'; },
      (mail: Mail) => { scan(mail, 2).time = '2026-02-30 09:00:00'; },
      (mail: Mail) => { scan(mail, 2).time = '2026-09-01T15:25:00+08:00'; },
      (mail: Mail) => { Object.assign(scan(mail, 2), { operation: '', stateDesc: '' }); },
    ]) {
      expect(() => parseChinaPostTraces(edit('delivered', change), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const missing = fixture('delivered');
    Reflect.deleteProperty(missing.info, 'mail');
    expect(() => parseChinaPostTraces(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChinaPostTraces({ msg: 'SUCCESS' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('removes duplicate scans and flags a history it had to cut', () => {
    const duplicate = parseChinaPostTraces(edit('delivered', (mail) => { scans(mail).push({ ...scan(mail, 2) }); }), NUMBER);
    expect(duplicate.events?.filter((event) => event.provider_code)).toHaveLength(3);
    const long = parseChinaPostTraces(edit('delivered', (mail) => {
      mail.mailInfos = Array.from({ length: 120 }, (_, index) => ({ ...scan(mail, 0), time: `2026-08-${String(1 + (index % 28)).padStart(2, '0')} 08:${String(index % 60).padStart(2, '0')}:00` }));
      mail.mailInfoCount = 120;
    }), NUMBER);
    expect(long.events).toHaveLength(100);
    expect(long.history_truncated).toBe(true);
    const accepted = parseChinaPostTraces(edit('delivered', (mail) => {
      mail.mailInfos = Array.from({ length: 120 }, (_, index) => ({ ...scan(mail, 0), time: `2026-08-${String(15 + (index % 14)).padStart(2, '0')} 08:${String(index % 60).padStart(2, '0')}:00` }));
      mail.mailInfoCount = 130;
    }), NUMBER);
    expect(accepted.events).toHaveLength(100);
    expect(accepted.events?.at(-1)).toMatchObject({ description: 'Accepted', stage: 'accepted' });
    expect(accepted.history_truncated).toBe(true);
  });

  it('flags a full guest window whose count is missing or unreadable', () => {
    const counted = (count: unknown, keep = 3) => parseChinaPostTraces(edit('delivered', (mail) => {
      if (count === undefined) delete mail.mailInfoCount;
      else mail.mailInfoCount = count;
      mail.mailInfos = scans(mail).slice(3 - keep);
    }), NUMBER);
    expect(counted('40')).toMatchObject({ history_truncated: true });
    expect(counted('40').events).toHaveLength(4);
    for (const count of [undefined, null, '', 'many', -1, 4.5, {}]) {
      const result = counted(count);
      expect(result.history_truncated, JSON.stringify(count)).toBe(true);
      expect(result.events?.map((event) => event.provider_code)).toEqual(['463', '462', '461']);
    }
    expect(counted(undefined, 2).history_truncated).toBeUndefined();
    expect(counted('2', 2).history_truncated).toBeUndefined();
    expect(counted(3).history_truncated).toBeUndefined();
  });

  it('reads only the time and office of a collector that precedes the returned scans', () => {
    const accepted = (change: (collector: Record<string, unknown>) => void) => parseChinaPostTraces(edit('delivered', (mail) => {
      change(mail.collector as Record<string, unknown>);
    }), NUMBER).events?.slice(3);
    expect(accepted(() => undefined)).toEqual([
      { ...china('2026-08-14T16:13:38'), description: 'Accepted', location: '示例市揽投部', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(accepted((collector) => { collector.orgName = ''; })).toEqual([
      { ...china('2026-08-14T16:13:38'), description: 'Accepted', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    for (const change of [
      (collector: Record<string, unknown>) => { collector.opTime = '2026-09-01 08:10:00'; },
      (collector: Record<string, unknown>) => { collector.opTime = '2026-09-02 08:10:00'; },
      (collector: Record<string, unknown>) => { collector.opTime = ''; },
      (collector: Record<string, unknown>) => { collector.opTime = '2026-02-30 09:00:00'; },
      (collector: Record<string, unknown>) => { delete collector.opTime; },
    ]) {
      expect(accepted(change)).toEqual([]);
    }
    const none = parseChinaPostTraces(edit('delivered', (mail) => { mail.collector = null; }), NUMBER);
    expect(none.events).toHaveLength(3);
    expect(none.history_truncated).toBe(true);
    const complete = parseChinaPostTraces(edit('delivered', (mail) => { mail.mailInfoCount = 3; }), NUMBER);
    expect(complete.events).toHaveLength(3);
    expect(JSON.stringify(parseChinaPostTraces(fixture('delivered'), NUMBER))).not.toMatch(/PRIVATE|99999999|00000001|10000000000/);
  });

  it("dates an acceptance abroad on that country's clock, with the country in English", () => {
    const accepted = (orgName: string) => parseChinaPostTraces(edit('delivered', (mail) => {
      Object.assign(mail.collector as Record<string, unknown>, { orgName });
    }), NUMBER).events?.[3];
    expect(accepted('日本')).toEqual({ local_time: '2026-08-14T16:13:38', time: '2026-08-14T16:13:38+09:00', time_zone: 'Asia/Tokyo', time_zone_basis: 'place',
      description: 'Accepted', location: 'Japan', stage: 'accepted', stage_source: 'carrier_map' });
    // A country on several clocks leaves the wall clock.
    expect(accepted('美国')).toEqual({ local_time: '2026-08-14T16:13:38', description: 'Accepted', location: 'United States', stage: 'accepted', stage_source: 'carrier_map' });
    expect(accepted('中国')).toMatchObject({ time: '2026-08-14T16:13:38+08:00' });
    // The scan itself, while it is among the newest: the country is in its text.
    const [first] = parseChinaPostTraces(edit('delivered', (mail) => {
      mail.mailInfos = [{ ...scan(mail, 0), operation: '【英国】已收件', orgName: '', orgCode: '' }];
      delete mail.collector;
    }), NUMBER).events!;
    expect(first).toMatchObject({ description: 'Accepted', time_zone: 'Europe/London', time_zone_basis: 'place' });
  });

  it('keeps domestic flight legs', () => {
    const result = parseChinaPostTraces(edit('customs', (mail) => {
      Object.assign(scan(mail, 1), { operationCode: '911', operation: '邮件已乘机由【示例市】飞往【示例二市】', stateDesc: '已起飞', orgName: '示例航站包件车间' });
      Object.assign(scan(mail, 2), { operationCode: '912', operation: '邮件到达【示例二市】，准备发往【示例航空中心】', stateDesc: '已落地', orgName: '示例航空中心' });
      mail.stateDesc = '已落地';
    }), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Arrival' });
    expect(result.events?.slice(0, 2)).toEqual([
      { ...china('2026-09-03T10:06:42'), description: 'Arrival', location: '示例航空中心', provider_code: '912', stage: 'in_transit', stage_source: 'carrier_map' },
      { ...china('2026-09-03T09:38:32'), description: 'Left on a flight', location: '示例航站包件车间', provider_code: '911', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
  });

  it('falls back to the state label for unmapped scan codes and keeps unknown labels unclassified', () => {
    const relabelled = parseChinaPostTraces(edit('delivered', (mail) => {
      scan(mail, 2).operationCode = '999';
    }), NUMBER);
    expect(relabelled).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(relabelled.events?.[0]).toMatchObject({ provider_code: '999', stage: 'delivered' });
    const unknown = parseChinaPostTraces(edit('delivered', (mail) => {
      Object.assign(scan(mail, 2), { operationCode: '999', operation: '邮件状态变更', stateDesc: '未知状态' });
      mail.stateDesc = '未知状态';
    }), NUMBER);
    expect(unknown.status).toBe('unknown');
    expect(unknown.current_stage).toBeUndefined();
    expect(unknown.events?.[0]).not.toHaveProperty('stage');
    const fromMail = parseChinaPostTraces(edit('delivered', (mail) => {
      Object.assign(scan(mail, 2), { operationCode: '999', stateDesc: '' });
    }), NUMBER);
    expect(fromMail).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    for (const [state, status, stage] of [['正在安排派送', 'out_for_delivery', 'out_for_delivery'], ['待退回', 'exception', 'exception'],
      ['退回寄件人', 'exception', 'exception'], ['已退回', 'exception', 'returned']]) {
      const labelled = parseChinaPostTraces(edit('delivered', (mail) => {
        Object.assign(scan(mail, 2), { operationCode: '999', operation: '邮件状态变更', stateDesc: state });
      }), NUMBER);
      expect(labelled, state).toMatchObject({ status, current_stage: stage, current_stage_source: 'carrier_map' });
      expect(labelled.events?.[0]?.return_state, state).toBe(state === '退回寄件人' ? 'under_way' : undefined);
    }
    const numeric = parseChinaPostTraces(edit('delivered', (mail) => { scan(mail, 2).operationCode = 463; }), NUMBER);
    expect(numeric.events?.[0]).toMatchObject({ provider_code: '463', stage: 'delivered' });
  });

  it("gives each fixture scan the stage its status map answers for the scan's code and wording", () => {
    for (const name of ['delivered', 'returned', 'customs']) {
      for (const event of parseChinaPostTraces(fixture(name), NUMBER).events ?? []) {
        expect(statusMap.stage(event.provider_code ?? null, normalizeStatusWording(event.description ?? '')), `${name}: ${event.description}`)
          .toBe(event.stage);
      }
    }
  });

  it("reads a centre's security-check return as an exception, as its relayed copy reads, not by its in-transit label", () => {
    const result = parseChinaPostTraces(edit('delivered', (mail) => {
      mail.mailInfos = [scan(mail, 0), { ...scan(mail, 0), operationCode: '447', operation: '【示例市处理中心】退回，备注:安检退回', stateDesc: '运送中',
        orgName: '示例市处理中心', orgCode: '00000001', time: '2026-08-02 22:13:47' }];
      mail.stateDesc = '运送中';
    }), NUMBER);
    expect(result.events?.[0]).toMatchObject({ provider_code: '447', stage: 'exception', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(statusMap.stage('447', normalizeStatusWording('【示例市处理中心】退回，备注:安检退回'))).toBe('exception');
  });

  it('reads the return at the exchange office as an exception, not by its in-transit label', () => {
    const result = parseChinaPostTraces(edit('delivered', (mail) => {
      mail.mailInfos = [scan(mail, 0), { ...scan(mail, 0), operationCode: '482', operation: '【示例国际邮件互换局】退回', stateDesc: '运送中',
        orgName: '示例国际邮件互换局', orgCode: '00000001', time: '2026-08-02 22:13:47' }];
      mail.stateDesc = '运送中';
    }), NUMBER);
    expect(result.events?.[0]).toMatchObject({ provider_code: '482', stage: 'exception', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('places a foreign scan without an office name in the destination country its code names, in English', () => {
    const located = (orgCode: unknown, receiverCountryName = '美国') => parseChinaPostTraces(edit('delivered', (mail) => {
      Object.assign(scan(mail, 0), { operationCode: '489', operation: '离开境外经转局', orgName: '', orgCode });
      mail.receiverCountryName = receiverCountryName;
    }), NUMBER).events?.[2];
    expect(located('US')).toMatchObject({ description: 'Departed from a transit office abroad', location: 'United States', provider_code: '489' });
    expect(located('us')).toMatchObject({ location: 'United States' });
    // A UPU office of exchange code starts with its country's code.
    expect(located('USJFKA')).toMatchObject({ location: 'United States' });
    expect(located('COBOGC', '哥伦比亚')).toMatchObject({ location: 'Colombia' });
    // A transit country, an airline, a Chinese office or an unknown destination stays unplaced.
    for (const [orgCode, country] of [['BR', '美国'], ['CF', '美国'], ['HKG', '美国'], ['00000001', '美国'], ['', '美国'], [null, '美国'],
      ['US', '示例国'], ['US', ''], ['COBOGC', '美国'], ['USJFK', '美国'], ['USJFKAB', '美国'], ['US0001', '美国']]) {
      expect(located(orgCode, country!), `${orgCode} ${country}`).not.toHaveProperty('location');
    }
  });

  it("never places a scan at an airline's name", () => {
    const placed = (orgCode: string, orgName: string, receiverCountryName = '波兰') => parseChinaPostTraces(edit('customs', (mail) => {
      Object.assign(scan(mail, 2), { operationCode: '500', operation: '航空公司接收', stateDesc: '运送中', orgCode, orgName });
      mail.receiverCountryName = receiverCountryName;
    }), NUMBER).events?.[0];
    expect(placed('CF', '邮政航空')).toEqual({ ...china('2026-09-03T10:06:42'), description: 'Received by airline', provider_code: '500', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(placed('CF', '示例航空公司')).not.toHaveProperty('location');
    // Not even when the airline's code is also the destination's country code.
    expect(placed('CF', '邮政航空', '中非共和国')).not.toHaveProperty('location');
    expect(placed('CF', '', '中非共和国')).toMatchObject({ location: 'Central African Republic' });
    for (const office of ['HKG', '示例航空中心', '示例国际机场']) expect(placed('HKG', office)).toMatchObject({ location: office });
  });

  it('stages the arrival in the destination country and its import customs by their codes', () => {
    const scanned = (operationCode: string, operation: string) => parseChinaPostTraces(edit('customs', (mail) => {
      Object.assign(scan(mail, 2), { operationCode, operation, stateDesc: '运送中' });
    }), NUMBER).events?.[0];
    expect(scanned('516', '到达寄达地')).toMatchObject({ description: 'Arrive at the place of destination', stage: 'in_transit' });
    expect(scanned('521', '离开口岸')).toMatchObject({ provider_code: '521', stage: 'in_transit' });
    expect(statusMap.stage('521', '离开口岸')).toBe('in_transit');
    expect(scanned('486', '送交境外进口海关')).toMatchObject({ description: 'Presented to import customs abroad', stage: 'customs' });
    expect(scanned('493', '境外进口海关留存待验(等待提交给边境机构/安全部门)'))
      .toMatchObject({ description: 'Held by import customs abroad for inspection', stage: 'customs' });
    expect(scanned('562', '需支付税款和/或关税')).toMatchObject({ description: 'Taxes or duties to pay', stage: 'customs' });
  });

  it("stages China's own import customs by their codes, not by the label that reads in clearance to the end", () => {
    const scanned = (operationCode: string, operation: string) => parseChinaPostTraces(edit('customs', (mail) => {
      Object.assign(scan(mail, 2), { operationCode, operation, stateDesc: '清关中' });
    }), NUMBER).events?.[0];
    for (const [code, operation, description, stage, template] of [
      ['C_005', '等待用户缴税', 'Waiting for the recipient to pay the import taxes', 'customs', 'duties_due'],
      ['C_007', '申报审核未通过', 'Customs declaration not approved', 'customs', undefined],
      ['C_010', '需提交货物报关材料或办理退运手续', 'Formal customs documents or a return to the sender needed', 'customs', undefined],
      ['C_008', '已放行', 'Released by customs', 'in_transit', 'customs_cleared'],
      ['C_003', '运输中', 'In transit', 'in_transit', 'on_the_way'],
    ] as const) {
      const event = scanned(code, operation);
      expect(event, code).toMatchObject({ description, stage, provider_code: code });
      expect(event, code).not.toHaveProperty('original_description');
      expect(scanTemplate('china-post', { providerCode: code, description, stage })?.id, code).toBe(template);
      expect(statusMap.stage(code, description), code).toBe(stage);
    }
    // The clause speaks of the recipient without naming one; the broker's telephone after it stays beside it.
    const asked = scanned('C_006', '待收件人向海关提交申报材料，示例国际报关行，电话：000-00000000');
    expect(asked).toMatchObject({ description: 'Waiting for the recipient to submit the customs declaration', stage: 'customs',
      original_description: '待收件人向海关提交申报材料，示例国际报关行，电话：000-00000000' });
    expect(scanTemplate('china-post', { providerCode: 'C_006', description: 'Waiting for the recipient to submit the customs declaration', stage: 'customs' })?.id).toBe('customs_documents_missing');
  });

  it("places a scan only the destination post writes there when it names no office yet", () => {
    const unnamed = (operationCode: string, operation: string, receiverCountryName = '西班牙') => dateLocalClocks('china-post', parseChinaPostTraces(edit('customs', (mail) => {
      mail.receiverCountryName = receiverCountryName;
      Object.assign(scan(mail, 2), { operationCode, operation, stateDesc: '运送中', orgCode: '', orgName: null, time: '2026-12-18 08:18:00' });
    }), NUMBER)).events?.[0];
    expect(unnamed('487', '到达寄达国')).toMatchObject({ time: '2026-12-18T08:18:00+01:00', local_time: '2026-12-18T08:18:00', location: 'Spain' });
    expect(unnamed('459', '到达寄达地处理中心')).toMatchObject({ time: '2026-12-18T08:18:00+01:00', location: 'Spain' });
    // Argentina's post writes its scans on UTC.
    expect(unnamed('459', '到达寄达地处理中心', '阿根廷')).toMatchObject({ time: '2026-12-18T08:18:00Z', local_time: '2026-12-18T08:18:00',
      time_zone: 'UTC', time_zone_basis: 'carrier', location: 'Argentina' });
    // La Poste writes Réunion's on Paris's clock, under its own office's name or France's.
    for (const orgName of ['', '留尼汪', '法国']) {
      const result = parseChinaPostTraces(edit('delivered', (mail) => {
        mail.receiverCountryName = '留尼汪';
        Object.assign(scan(mail, 0), { operationCode: '490', operation: '境外投递点留存', stateDesc: '运送中', orgCode: '', orgName, time: '2026-12-18 08:18:00' });
      }), NUMBER);
      expect(result.events!.find((event) => event.provider_code === '490')).toMatchObject({ time: '2026-12-18T08:18:00+01:00', local_time: '2026-12-18T08:18:00',
        time_zone: 'Europe/Paris', time_zone_basis: 'carrier' });
    }
    // A transit office can stand in another country, and a reply that names no destination places nothing.
    for (const elsewhere of [unnamed('489', '离开境外经转局'), unnamed('487', '到达寄达国', '')]) {
      expect(elsewhere).toMatchObject({ time: '2026-12-18T08:18:00+08:00' });
      expect(elsewhere).not.toHaveProperty('location');
    }
  });

  it('keeps the wall clock of the destination post\'s failed attempt', () => {
    const attempted = parseChinaPostTraces(edit('delivered', (mail) => {
      mail.receiverCountryName = '哥伦比亚';
      Object.assign(scan(mail, 0), { operationCode: '462', operation: '【哥伦比亚】安排投递', stateDesc: '派送中', orgCode: 'CO', orgName: '哥伦比亚', time: '2026-08-26 08:04:00' });
      Object.assign(scan(mail, 1), { operationCode: '542', operation: '【哥伦比亚】投递失败', stateDesc: '运送中', orgCode: 'CO', orgName: '哥伦比亚', time: '2026-08-26 16:19:00' });
    }), NUMBER);
    const attempt = attempted.events?.find((event) => event.provider_code === '542');
    expect(attempt).toMatchObject({ local_time: '2026-08-26T16:19:00', location: 'Colombia', stage: 'failed_attempt' });
    expect(attempt?.time).toBeUndefined();
  });

  it('keeps a delivery that destination offices scanned again afterwards', () => {
    // Oldest first, as the service sends them: out for delivery, delivered,
    // then the destination office of exchange's arrival scan, uploaded later.
    const late = (newer: Record<string, unknown>) => edit('delivered', (mail) => {
      mail.receiverCountryName = '哥伦比亚';
      mail.stateDesc = '到达境外目的地';
      mail.mailInfoCount = 27;
      Object.assign(scan(mail, 0), { operationCode: '462', operation: '【哥伦比亚】安排投递', stateDesc: '派送中', orgCode: 'CO', orgName: '哥伦比亚', time: '2026-08-26 08:04:00' });
      Object.assign(scan(mail, 1), { operationCode: '463', operation: '【哥伦比亚】已妥投', stateDesc: '已签收', orgCode: 'CO', orgName: '哥伦比亚', time: '2026-08-26 16:19:00' });
      Object.assign(scan(mail, 2), { operationCode: '459', operation: '到达寄达地处理中心', stateDesc: '到达境外目的地', orgCode: 'COBOGC', orgName: '', time: '2026-09-03 14:13:00', ...newer });
    });
    const result = parseChinaPostTraces(late({}), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update_local: '2026-09-03T14:13:00', destination_country: 'CO', history_truncated: true });
    expect(result.events?.slice(0, 3)).toEqual([
      { local_time: '2026-09-03T14:13:00', description: 'Arrival at processing center in the destination country', location: 'Colombia', provider_code: '459', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2026-08-26T16:19:00', description: 'Delivered', location: 'Colombia', provider_code: '463', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-08-26T08:04:00', description: 'Out for delivery', location: 'Colombia', provider_code: '462', stage: 'out_for_delivery', stage_source: 'carrier_map' },
    ]);
    for (const event of result.events ?? []) {
      expect(statusMap.stage(event.provider_code ?? null, normalizeStatusWording(event.description ?? '')), event.description).toBe(event.stage);
    }
    // The destination's other inbound processing codes count too, and so does an office named after the country.
    for (const operationCode of ['460', '461', '489']) {
      expect(parseChinaPostTraces(late({ operationCode }), NUMBER), operationCode).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
    expect(parseChinaPostTraces(late({ orgCode: '', orgName: '哥伦比亚' }), NUMBER)).toMatchObject({ status: 'delivered' });
    // Nor does the arrival at their pickup point with the delivery's own clock: the item was collected.
    expect(parseChinaPostTraces(late({ operationCode: '491', operation: '到达境外自提点', time: '2026-08-26 16:19:00' }), NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
    // Any other newer scan sets the status: a return, an attempt, another
    // delivery round, a scan outside the destination, export customs on the
    // way back, a code staged only by its state label, or one without a stage.
    for (const [newer, status, stage] of [
      [{ operationCode: '711', operation: '已退回', stateDesc: '已退回' }, 'exception', 'returned'],
      [{ operationCode: '542', operation: '已试投/投递失败', stateDesc: '运送中' }, 'exception', 'failed_attempt'],
      [{ operationCode: '462', operation: '【哥伦比亚】安排投递', stateDesc: '派送中' }, 'out_for_delivery', 'out_for_delivery'],
      [{ operationCode: '491', operation: '到达境外自提点', stateDesc: '运送中' }, 'in_transit', 'ready_for_pickup'],
      [{ operationCode: '954', operation: '邮件到达【示例市国际互换局】', stateDesc: '运送中', orgCode: '00000001', orgName: '示例市国际互换局' }, 'in_transit', 'in_transit'],
      [{ orgCode: 'USJFKA' }, 'in_transit', 'in_transit'],
      [{ operationCode: 'EXA', operation: '送交出口海关', stateDesc: '清关中' }, 'in_transit', 'customs'],
      [{ operationCode: '999', operation: '进口海关/留存待验', stateDesc: '清关中' }, 'in_transit', 'customs'],
      [{ operationCode: '999', operation: '邮件处理', stateDesc: '运送中' }, 'in_transit', 'in_transit'],
      [{ operationCode: '999', operation: '邮件状态变更', stateDesc: '未知状态' }, 'in_transit', 'in_transit'],
    ] as const) {
      expect(parseChinaPostTraces(late(newer), NUMBER), JSON.stringify(newer)).toMatchObject({ status, current_stage: stage });
    }
    expect(parseChinaPostTraces(late({ operationCode: '999', operation: '邮件状态变更', stateDesc: '未知状态' }), NUMBER).last_status_text).toBe('邮件状态变更');
  });

  it('reads a delivery logged after the return to the sender as that return', () => {
    const delivered = (codes: readonly string[]) => parseChinaPostTraces(edit('delivered', (mail) => {
      mail.receiverCountryName = '爱尔兰';
      mail.mailInfoCount = codes.length;
      const base = scan(mail, 0);
      const rows: Record<string, Record<string, unknown>> = {
        EXA: { operationCode: 'EXA', operation: '送交出口海关', stateDesc: '清关中' },
        '705': { operationCode: '705', operation: '邮件于12月16日投递', stateDesc: '运送中' },
        '711': { operationCode: '711', operation: '已退回', stateDesc: '已退回' },
        '704': { operationCode: '704', operation: '已妥投', stateDesc: '已签收' },
      };
      mail.mailInfos = codes.map((code, index) => ({ ...base, ...rows[code], orgCode: '', orgName: '示例市揽投部', time: `2026-12-1${5 + index} 09:00:00` }));
    }), NUMBER);
    // Oldest first: an item bound abroad stopped at export, sent back, then delivered at the sender's own office.
    expect(delivered(['EXA', '705', '711', '704'])).toMatchObject({ status: 'exception', current_stage: 'returned',
      events: [{ provider_code: '704', stage: 'returned' }, { provider_code: '711', stage: 'returned' }, {}, {}] });
    // Without the return, the delivery stands.
    expect(delivered(['EXA', '705', '704'])).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it("dates China Post's own scans on China's clock and the destination post's by their place", () => {
    const result = dateLocalClocks('china-post', parseChinaPostTraces(edit('delivered', (mail) => {
      mail.receiverCountryName = '日本';
      mail.mailInfoCount = 5;
      // Oldest first: the landing, the arrival at the destination, a transit office there, its processing centre, its office of exchange's hold, its import customs, a pickup point, its round and its delivery.
      const base = scan(mail, 0);
      mail.mailInfos = [
        { ...base, operationCode: '505', operation: '飞机进港', stateDesc: '运送中', orgCode: '', orgName: '', time: '2026-09-01 05:00:00' },
        { ...base, operationCode: '516', operation: '到达寄达地', stateDesc: '到达境外目的地', orgCode: 'JP', orgName: '日本', time: '2026-09-01 07:55:00' },
        { ...base, operationCode: '488', operation: '到达境外经转局', stateDesc: '运送中', orgCode: 'JP', orgName: '日本', time: '2026-09-01 22:40:00' },
        { ...base, operationCode: '459', operation: '到达寄达地处理中心', stateDesc: '到达境外目的地', orgCode: 'JP', orgName: '日本', time: '2026-09-01 23:04:00' },
        { ...base, operationCode: '485', operation: '境外进口互换局留存', stateDesc: '到达境外目的地', orgCode: 'JP', orgName: '日本', time: '2026-09-01 23:05:00' },
        { ...base, operationCode: '486', operation: '送交境外进口海关', stateDesc: '清关中', orgCode: 'JP', orgName: '日本', time: '2026-09-02 08:59:00' },
        { ...base, operationCode: '493', operation: '境外进口海关留存待验(等待提交给边境机构/安全部门)', stateDesc: '清关中', orgCode: 'JP', orgName: '日本', time: '2026-09-02 09:00:00' },
        { ...base, operationCode: '562', operation: '需支付税款和/或关税', stateDesc: '运送中', orgCode: '', orgName: '', time: '2026-09-02 17:02:00' },
        { ...base, operationCode: '487', operation: '寄达地海关允许进口', stateDesc: '运送中', orgCode: 'JP', orgName: '日本', time: '2026-09-02 17:03:00' },
        { ...base, operationCode: '460', operation: '离开【日本】处理中心', stateDesc: '运送中', orgCode: 'JP', orgName: '日本', time: '2026-09-02 17:04:00' },
        { ...base, operationCode: '538', operation: '已送交承运商', stateDesc: '运送中', orgCode: 'JP', orgName: '日本', time: '2026-09-02 18:20:00' },
        { ...base, operationCode: '491', operation: '到达境外自提点', stateDesc: '运送中', orgCode: 'JP', orgName: '日本', time: '2026-09-02 20:15:00' },
        { ...base, operationCode: '462', operation: '【日本】安排投递', stateDesc: '派送中', orgCode: 'JP', orgName: '日本', time: '2026-09-03 08:30:00' },
        { ...base, operationCode: '463', operation: '【日本】已妥投', stateDesc: '已签收', orgCode: 'JP', orgName: '日本', time: '2026-09-03 13:10:00' },
      ];
    }), NUMBER));
    // The destination post's processing and customs scans match its own record to the minute.
    expect(result.events?.map((event) => [event.provider_code, event.time, event.time_zone_basis])).toEqual([
      ['463', '2026-09-03T13:10:00+09:00', 'place'],
      ['462', '2026-09-03T08:30:00+09:00', 'place'],
      ['491', '2026-09-02T20:15:00+09:00', 'place'],
      ['538', '2026-09-02T18:20:00+09:00', 'place'],
      ['460', '2026-09-02T17:04:00+09:00', 'place'],
      ['487', '2026-09-02T17:03:00+09:00', 'place'],
      ['562', '2026-09-02T17:02:00+09:00', 'neighbour'],
      ['493', '2026-09-02T09:00:00+09:00', 'place'],
      ['486', '2026-09-02T08:59:00+09:00', 'place'],
      ['485', '2026-09-01T23:05:00+09:00', 'place'],
      ['459', '2026-09-01T23:04:00+09:00', 'place'],
      ['488', '2026-09-01T22:40:00+09:00', 'place'],
      ['516', '2026-09-01T07:55:00+09:00', 'place'],
      ['505', '2026-09-01T05:00:00+08:00', 'carrier'],
    ]);
    expect(result.last_update).toBe('2026-09-03T13:10:00+09:00');
  });

  it("keeps the sending post's scans of an item from abroad on that post's clock, and China Post's own on China's", () => {
    const from = (abroad: string, collector: Record<string, string>, scans: Record<string, string>[], count: number) => {
      const payload = edit('delivered', (mail) => {
        const base = scan(mail, 0);
        mail.mailNo = abroad;
        mail.receiverCountryName = '';
        mail.mailInfoCount = count;
        mail.collector = { ...mail.collector as Record<string, unknown>, ...collector };
        mail.mailInfos = scans.map((row) => ({ ...base, ...row }));
      });
      return dateLocalClocks('china-post', parseChinaPostTraces(payload, abroad)).events
        ?.map((event) => [event.provider_code ?? '', event.time ?? `local ${event.local_time}`, event.location, event.stage]);
    };
    const landed = { operationCode: '954', operation: '到达【示例航空中心】', stateDesc: '运送中', orgCode: '20130900', orgName: '示例航空中心', time: '2026-09-04 21:10:00' };
    // The acceptance the app keeps from the sending post's record.
    expect(from('EM999999995JP', { orgCode: 'JP', orgName: '日本', opTime: '2026-09-01 15:20:00' }, [landed], 5)).toEqual([
      ['954', '2026-09-04T21:10:00+08:00', '示例航空中心', 'in_transit'], ['', '2026-09-01T15:20:00+09:00', 'Japan', 'accepted']]);
    // Its collection and its office of exchange, named by the code alone.
    const sent = [{ operationCode: '464', operation: '【示例】已收件', stateDesc: '已揽收', orgCode: 'GB', orgName: '英国', time: '2026-09-01 16:05:00' },
      { operationCode: '494', operation: '离开境外出口互换局', stateDesc: '运送中', orgCode: 'GBLALA', orgName: '', time: '2026-09-02 09:12:00' }];
    expect(from('RX999999995GB', { orgCode: 'GB', orgName: '英国', opTime: '2026-09-01 16:05:00' }, [...sent, landed], 3)).toEqual([
      ['954', '2026-09-04T21:10:00+08:00', '示例航空中心', 'in_transit'], ['494', '2026-09-02T09:12:00+01:00', 'United Kingdom', 'in_transit'],
      ['464', '2026-09-01T16:05:00+01:00', 'United Kingdom', 'accepted']]);
    // A country with several clocks: the shared step picks one, as for any place that names the country alone.
    expect(from('RX999999995AU', { orgCode: 'AU', orgName: '澳大利亚', opTime: '2026-09-01 11:30:00' }, [landed], 4)).toEqual([
      ['954', '2026-09-04T21:10:00+08:00', '示例航空中心', 'in_transit'], ['', '2026-09-01T11:30:00+10:00', 'Australia', 'accepted']]);
    // An import China Post itself took in keeps China's.
    expect(from('BZ999999995US', { orgCode: '51000000', orgName: '示例营业部', opTime: '2026-09-03 10:00:00' }, [landed], 4)).toEqual([
      ['954', '2026-09-04T21:10:00+08:00', '示例航空中心', 'in_transit'], ['', '2026-09-03T10:00:00+08:00', '示例营业部', 'accepted']]);
  });

  it("dates a landing in Australia or New Zealand on that country's clock, and a stop on the way on China's", () => {
    const landing = (country: string, flights: [string, string][]) => parseChinaPostTraces(edit('delivered', (mail) => {
      mail.receiverCountryName = country;
      mail.mailInfoCount = flights.length;
      const base = scan(mail, 0);
      mail.mailInfos = flights.map(([operationCode, time]) => ({ ...base, operationCode, operation: operationCode === '505' ? '飞机进港' : '航空公司启运',
        stateDesc: '运送中', orgCode: '', orgName: '', time }));
    }), NUMBER).events?.[0];
    // Nine hours in flight; on China's clock, twelve.
    expect(landing('澳大利亚', [['457', '2026-12-02 00:06:00'], ['505', '2026-12-02 12:21:00']])).toMatchObject({
      local_time: '2026-12-02T12:21:00', time: '2026-12-02T12:21:00+11:00', time_zone: 'Australia/Sydney', time_zone_basis: 'destination' });
    expect(landing('新西兰', [['457', '2026-12-02 21:21:00'], ['505', '2026-12-03 13:41:00']])).toMatchObject({
      time: '2026-12-03T13:41:00+13:00', time_zone: 'Pacific/Auckland' });
    expect(landing('新西兰', [['505', '2026-12-03 13:41:00']])).toMatchObject({ time: '2026-12-03T13:41:00+13:00' });
    // A stop an hour and a half after the departure by the digits: Sydney's clock would put it before it.
    expect(landing('澳大利亚', [['457', '2026-12-02 14:14:00'], ['505', '2026-12-02 15:46:00']])).toMatchObject({ time: '2026-12-02T15:46:00+08:00', time_zone_basis: 'carrier' });
    expect(landing('西班牙', [['457', '2026-12-02 12:25:00'], ['505', '2026-12-02 23:25:00']])).toMatchObject({ time: '2026-12-02T23:25:00+08:00', time_zone_basis: 'carrier' });
  });

  it('keeps the receiver country label when it has no ISO code', () => {
    const result = parseChinaPostTraces(edit('delivered', (mail) => { mail.receiverCountryName = '示例国'; }), NUMBER);
    expect(result.destination_country).toBeUndefined();
    expect(result.destination_country_name).toBe('示例国');
    const empty = parseChinaPostTraces(edit('delivered', (mail) => { mail.receiverCountryName = ''; }), NUMBER);
    expect(empty).not.toHaveProperty('destination_country');
    expect(empty).not.toHaveProperty('destination_country_name');
  });
});

describe('China Post scan text', () => {
  it.each([
    ['【日本】已妥投', '已签收', '【日本】已妥投'],
    ['离开【澳大利亚】处理中心', '到达境外目的地', '离开【澳大利亚】处理中心'],
    ['邮件离开【示例市国际互换局】，正在发往下一站', '运送中', '邮件离开【示例市国际互换局】'],
    ['邮件已乘机由【示例市】飞往【示例二市】', '已起飞', '邮件已乘机由【示例市】飞往【示例二市】'],
    ['邮件到达【示例市】，准备发往【示例航空中心】', '已落地', '邮件到达【示例市】'],
    ['邮件到达【示例航站包件车间】', '运送中', '邮件到达【示例航站包件车间】'],
    ['邮件到达【示例县】', '运送中', '邮件到达【示例县】'],
    ['快件离开【示例航空枢纽】，正在发往下一站', '运送中', '快件离开【示例航空枢纽】'],
    ['邮件到达【示例花园小区】', '运送中', '运送中'],
    ['邮件到达【示例自治州】', '运送中', '邮件到达【示例自治州】'],
    ['波兰，到达口岸', '运送中', '到达口岸'],
    ['波兰', '运送中', '波兰'],
    ['波兰，投递员PRIVATE正在派送', '派送中', '波兰'],
    ['您的邮件已通过欧盟海关的审核，发往下环节处理', '运送中', '您的邮件已通过欧盟海关的审核，发往下环节处理'],
    ['您的邮件已通过欧盟海关的审核，投递员PRIVATE', '运送中', '您的邮件已通过欧盟海关的审核'],
    ['已妥投【王州】', '已签收', '已签收'],
    ['已妥投【李省】', '已签收', '已签收'],
    ['已试投/投递失败(不可抗力/特殊事件/计划下一个工作日尝试后续操作/配送)', '运送中', '已试投/投递失败(不可抗力/特殊事件/计划下一个工作日尝试后续操作/配送)'],
    ['【示例市揽投部】已收寄，揽投员：PRIVATE，电话：10000000000', '已揽收', '【示例市揽投部】已收寄'],
    ['已妥投【PRIVATE】', '已签收', '已签收'],
    ['您的邮件已由本人签收', '已签收', '已签收'],
    ['投递员PRIVATE正在派送', '派送中', '派送中'],
    ['请联系13800000000', '派送中', '派送中'],
    ['邮件到达【示例市揽投部', '运送中', '运送中'],
    ['', '运送中', '运送中'],
    ['签收人：PRIVATE', '电话10000000000', ''],
  ])('reads %s', (operation, state, expected) => {
    expect(chinaPostDescription(operation, state)).toBe(expected);
  });

  it('maps Chinese country labels to ISO codes', () => {
    expect(['美国', '日本', '巴西', '新西兰', '澳大利亚', '印度', '波兰', '英国', '德国', '香港', '中国香港特别行政区'].map(chinaPostCountry))
      .toEqual(['US', 'JP', 'BR', 'NZ', 'AU', 'IN', 'PL', 'GB', 'DE', 'HK', 'HK']);
    expect(chinaPostCountry('中华人民共和国')).toBe('CN');
    expect(['俄罗斯', '俄罗斯联邦'].map(chinaPostCountry)).toEqual(['RU', 'RU']);
    expect(chinaPostCountry('欧盟')).toBeUndefined();
    expect(chinaPostCountry('未知地区')).toBeUndefined();
  });
});

describe('China Post check step', () => {
  it('opens the trace like the app', () => {
    expect(() => checkChinaPostGate(fixture('check-open'))).not.toThrow();
    expect(() => checkChinaPostGate({ code: '000000', info: 1, msg: 'SUCCESS' })).not.toThrow();
    expect(() => checkChinaPostGate({ code: '000000', info: 2, msg: 'SUCCESS' })).toThrow(expect.objectContaining({ kind: 'input_required' }));
    expect(() => checkChinaPostGate({ code: '000000', info: 3, msg: 'SUCCESS' })).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    expect(() => checkChinaPostGate({ code: '000000', info: '5', msg: 'SUCCESS' })).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => checkChinaPostGate(fixture('signature-refused'))).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it.each([
    ['no-information', 'indeterminate'],
    ['signature-refused', 'challenge'],
    ['trace-not-opened', 'indeterminate'],
  ])('answers the %s trace reply as %s, never as not found', (name, kind) => {
    expect(() => parseChinaPostTraces(fixture(name), NUMBER)).toThrow(expect.objectContaining({ kind }));
  });

  it.each([
    [{ code: '100001', msg: '请登录后再查询' }, 'challenge'],
    [{ code: '200001', msg: '' }, 'challenge'],
    [{ code: '200002', msg: 'FAIL' }, 'challenge'],
    [{ code: '999999', msg: '登录过期,请重新登录' }, 'challenge'],
    [{ code: '999999', msg: '登陆过期' }, 'challenge'],
    [{ code: '100001', msg: '服务繁忙,请稍后再试' }, 'indeterminate'],
    [{ code: '999999', msg: '其他' }, 'indeterminate'],
    [{ code: 100001, msg: '暂无物流信息' }, 'schema'],
    [[], 'schema'],
  ])('classifies %j as %s', (payload, kind) => {
    expect(() => parseChinaPostTraces(payload, NUMBER)).toThrow(expect.objectContaining({ kind }));
  });
});
