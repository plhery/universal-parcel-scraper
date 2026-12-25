import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, STONEWZEALAND_API, STONEWZEALAND_SITE, StonewzealandTracker, stonewzealandLookupUrl } from './adapter.js';
import { normalizeStonewzealandNumber, parseStonewzealand, stonewzealandPlace, stonewzealandRow, stonewzealandZone } from './parser.js';
import { statusMap, stonewzealandStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const YTO = numbers.records[1]!.number;
const CUSTOMS = numbers.records[2]!.number;
const UNKNOWN = 'ST99999999999';
// After the samples' newest rows, on China's clock.
const READ_AT = Date.parse('2026-11-29T12:00:00+08:00');
type Fixture = 'delivered' | 'yto' | 'customs' | 'not-found';
const bytes = (name: Fixture) => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url));
// The server answers in GBK.
const raw = (name: Fixture) => new TextDecoder('gb18030').decode(bytes(name));
const changed = (from: string | RegExp, to: string) => raw('delivered').replace(from, to);
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html' }, ...init });
// The placeholders the fixtures carry for the couriers, the recipient and their phones.
const PEOPLE = /张三|李四|王五|赵六|某某|1[3-9]00000000|0599-0000000|网点电话|投诉/u;

describe('Stone New Zealand tracking lookup', () => {
  it('asks the tracking server for the whole waybill through the supplied transport, and reads its GBK', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const spaced = `${NUMBER.slice(0, 2).toLowerCase()} ${NUMBER.slice(2, 7)}-${NUMBER.slice(7)}`;
    const result = await new StonewzealandTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(spaced, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(stonewzealandLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(STONEWZEALAND_API);
    expect(Object.fromEntries(asked.searchParams)).toEqual({ MfcISAPICommand: 'EmsApiTrack', cno: NUMBER });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      Referer: STONEWZEALAND_SITE, 'User-Agent': 'SyntheticHost/1.0',
    } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'stonewzealand', step: 'direct', outcome: 'ok' }));
  });

  it('reads a parcel Yunda delivered newest first, its own rows by day and the courier\'s on China\'s clock', () => {
    const result = parseStonewzealand(raw('delivered'), NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '【南平市】您的快件已投递', last_update: '2026-01-23T16:16:00+08:00', last_update_local: '2026-01-23T16:16',
      expected_delivery: null, delivery_carrier: 'yunda', delivery_tracking_number: '312945133203985', receiver_address: '福建南平' });
    expect(viewerText({ ...result, events: [] })).not.toContain('福建南平');
    expect(parseStonewzealand(changed('<DES>福建南平</DES>', '<DES></DES>'), NUMBER, READ_AT)).not.toHaveProperty('receiver_address');
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('weight_kg');
    const events = result.events!;
    expect(events).toHaveLength(14);
    expect(events[0]).toEqual({ time: '2026-01-23T16:16:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'place',
      local_time: '2026-01-23T16:16', location: '福建松溪县公司', description: '【南平市】您的快件已投递', stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[1]).toMatchObject({ location: '福建松溪县公司', description: '【南平市】福建松溪县公司 快递员 正在为您派送', stage: 'out_for_delivery' });
    expect(events[2]).toMatchObject({ location: '福建南平建瓯网格仓', description: '【南平市】已到达 福建南平建瓯网格仓', stage: 'in_transit' });
    expect(events[10]).toMatchObject({ local_time: '2026-01-20T17:43', description: '【海口市】海南海口秀英区药谷公司 已揽收', stage: 'in_transit' });
    expect(events.slice(11)).toEqual([
      { local_time: '2025-12-08', location: '中国', description: '货物到达目的地海关，包裹进入清关流程', stage: 'customs', stage_source: 'carrier_map' },
      { local_time: '2025-12-04', location: '新西兰', description: '货物离开操作中心，发往目的地海关', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2025-12-02', location: '新西兰', description: '货件进入仓库分拣中心', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(events.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(result).toMatchObject({ signed_by: '某某', courier_name: '李四', courier_phone: '13900000000' });
    expect(viewerText(result)).not.toMatch(PEOPLE);
    // The couriers, the recipient and every phone stay out of the rows, with the hotline notices.
    expect(JSON.stringify(events)).not.toMatch(PEOPLE);
    expect(JSON.stringify(result)).not.toMatch(/如遇|公众号|外呼|\d{3,4}-\d{7}/u);
  });

  it('reads a parcel YTO left at a pickup point, with the collector, the courier and the point\'s address out of its rows', () => {
    const result = parseStonewzealand(raw('yto'), YTO, READ_AT);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: '您的快件已到达代收点，请及时取件', last_update: '2026-06-13T17:49:00+08:00',
      delivery_carrier: 'yto', delivery_tracking_number: 'YTG006554513091' });
    const events = result.events!;
    // A row without a place is the courier's in China too.
    expect(events[0]).toMatchObject({ time_zone: 'Asia/Shanghai', time_zone_basis: 'destination' });
    expect(events[0]).not.toHaveProperty('location');
    expect(events[1]).toMatchObject({ description: '【福建省福州市福清市龙江路】正在为您派件', stage: 'out_for_delivery' });
    expect(events.find((event) => event.local_time === '2026-06-11T14:38'))
      .toMatchObject({ description: '您的快件在【天津市宁河县】已揽收', location: '天津市宁河县', stage: 'in_transit' });
    expect(result).toMatchObject({ courier_name: '赵六', courier_phone: '13500000000', pickup_point: '苍霞村中美炸鸡对面228号店' });
    expect(viewerText(result)).not.toMatch(PEOPLE);
    expect(JSON.stringify(events)).not.toMatch(PEOPLE);
    expect(JSON.stringify(events)).not.toMatch(/炸鸡|228号|揽收人|95554/u);
  });

  it('reads a parcel at customs with Yunda\'s waybill assigned', () => {
    expect(parseStonewzealand(raw('customs'), CUSTOMS, READ_AT)).toMatchObject({ status: 'in_transit', current_stage: 'customs',
      last_update: null, last_update_local: '2026-09-30', delivery_carrier: 'yunda', delivery_tracking_number: '313119054048796' });
  });

  it('keeps a row\'s first sentence without the names, phones, recipient or signer it gives', () => {
    expect(stonewzealandRow('【海口市】海口公司-张三（13800000000） 已揽收（如遇物流问题，拨打专属电话：0898-00000000为您解决）'))
      .toEqual({ description: '【海口市】海口公司 已揽收' });
    expect(stonewzealandRow('【南平市】松溪县公司(0599-0000000) 快递员 李四(13900000000) 正在为您派送【95126为韵达快递员外呼专属号码，请放心接听】'))
      .toEqual({ description: '【南平市】松溪县公司 快递员 正在为您派送' });
    expect(stonewzealandRow('快递员李四正在为您派送')).toEqual({ description: '快递员正在为您派送' });
    expect(stonewzealandRow('快递员正在为您派送')).toEqual({ description: '快递员正在为您派送' });
    expect(stonewzealandRow('您的快件在【天津市】已揽收，揽收人: 王五（13600000000）【物流问题请致电（专属热线:95554）更快解决】'))
      .toEqual({ description: '您的快件在【天津市】已揽收' });
    expect(stonewzealandRow('【福清市龙江路】的赵六（13500000000）正在为您派件（95161号段为快递员专属号码，请放心接听）'))
      .toEqual({ description: '【福清市龙江路】正在为您派件' });
    expect(stonewzealandRow('【南平市】您的快件已投递，收件人：某某 ，如有疑问请电联快递员 李四(13900000000) ，网点电话：0599-0000000'))
      .toEqual({ description: '【南平市】您的快件已投递' });
    expect(stonewzealandRow('您的快件已由某某签收，感谢使用')).toEqual({ description: '您的快件已签收' });
    expect(stonewzealandRow('您的快件已签收，签收人：某某')).toEqual({ description: '您的快件已签收' });
    expect(stonewzealandRow('派送中，快递员：张三，电话13800000000')).toEqual({ description: '派送中' });
    expect(stonewzealandRow('您的快件已到达[代收点](某某便利店)某某路1号，请及时取件，请联系站点：13400000000。'))
      .toEqual({ description: '您的快件已到达代收点，请及时取件' });
    expect(stonewzealandRow('货物离开操作中心，发往目的地海关')).toEqual({ description: '货物离开操作中心，发往目的地海关' });
    expect(stonewzealandPlace('福建南平建瓯网格仓[0599-0000000]')).toBe('福建南平建瓯网格仓');
    expect(stonewzealandPlace('福建松溪县公司(0599-0000000)')).toBe('福建松溪县公司');
    expect(stonewzealandZone('新西兰')).toBeNull();
    expect(stonewzealandZone('中国')).toBeNull();
    expect(stonewzealandZone('天津转运中心')).toEqual({ zone: 'Asia/Shanghai', basis: 'place' });
  });

  it('names the Chinese courier only for its service and a number its rules take whole', () => {
    for (const [from, to] of [['<TRANSKIND>韵达', '<TRANSKIND>天天'], ['<TRANS_NBR>312945133203985', '<TRANS_NBR>'],
      ['<TRANS_NBR>312945133203985', `<TRANS_NBR>${NUMBER}`], ['<TRANS_NBR>312945133203985', '<TRANS_NBR>YT312945133203985']]) {
      const result = parseStonewzealand(changed(from!, to!), NUMBER, READ_AT);
      expect(result, to).not.toHaveProperty('delivery_carrier');
      expect(result, to).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseStonewzealand(raw('not-found'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseStonewzealand(raw('delivered'), 'ST44202508017', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseStonewzealand(changed(/^100/, '-1'), NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseStonewzealand(changed('<DATETIME>2025-12-04<', '<DATETIME>2025-12-34<'), NUMBER, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseStonewzealand(changed(/<TRACK_DATA>[\s\S]*<\/TRACK_DATA>/, '<TRACK_DATA>\r\n</TRACK_DATA>'), NUMBER, READ_AT))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    // A row dated after the lookup is not a scan yet.
    expect(parseStonewzealand(raw('delivered'), NUMBER, Date.parse('2026-01-23T14:00:00+08:00')).last_update_local).toBe('2026-01-23T13:22');
    const lookup = (body: BodyInit, init?: ResponseInit) => new StonewzealandTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(bytes('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(bytes('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://www.stonewzealand.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts a waybill shape only, without a request', async () => {
    expect(normalizeStonewzealandNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    for (const number of ['ST', 'STABCDEFGHIJ', `ST${'1'.repeat(30)}`, 'ST4420/2508016', '']) {
      expect(() => normalizeStonewzealandNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new StonewzealandTracker({ fetcher }).fetch('ST')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new StonewzealandTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'stonewzealand', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the rows by their sentence, whatever place the brackets name', () => {
    expect(stonewzealandStage('【福州市】已到达 福建福州分拨交付中心')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(stonewzealandStage('您的快件离开【上海转运中心】，已发往【杭州转运中心】')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(stonewzealandStage('【杭州市】杭州公司 快递员 正在为您派送')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(statusMap.stage(null, '货物到达目的地海关，包裹进入清关流程')).toBe('customs');
    expect(statusMap.stage('1', '货物到达目的地海关，包裹进入清关流程')).toBeUndefined();
    expect(statusMap.gaps).toEqual([]);
  });
});
