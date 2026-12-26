import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YINGHUI_ORIGIN, YinghuiTracker } from './adapter.js';
import { kingtransSigner, kingtransWording } from './contacts.js';
import { normalizeYinghuiNumber, parseYinghui, yinghuiClock } from './parser.js';
import { statusMap, yinghuiForm, yinghuiStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=utf-8' } });

describe('Yinghui International tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YinghuiTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 6)} ${NUMBER.slice(6)} `, { budgetMs: 5000 });
    expect(result.events).toHaveLength(14);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe(`${YINGHUI_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${YINGHUI_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST',
      headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'yinghui', step: 'direct', outcome: 'ok' }));
  });

  it('reads the record newest first on its wall clocks, eight hours after the import’s, with the line, the destination and the staff\'s phone', () => {
    const result = parseYinghui(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收',
      last_update: null, last_update_local: '2026-03-06T22:20:00', expected_delivery: null,
      service_name: '欧洲海运_T', destination_country: 'DE' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-03-06T22:20:00', '已签收', 'BERLIN', 'delivered'],
      ['2026-03-06T16:05:00', '即将交付', 'BERLIN', 'out_for_delivery'],
      ['2026-03-06T00:40:00', '尝试DHL投递——收货人已关闭', 'BERLIN', 'failed_attempt'],
      ['2026-03-05T14:10:00', '在终端接收', 'BERLIN', 'in_transit'],
      ['2026-03-05T05:30:00', '从码头发货', 'HAMBURG', 'in_transit'],
      ['2026-03-04T17:00:00', '已交DHL,可在官网自行查询', 'HAMBURG', 'in_transit'],
      ['2026-03-03T23:00:00', '已卸货在海外仓，等待操作出库', 'HAMBURG', 'in_transit'],
      ['2026-03-02T18:00:00', '目的地清关完成', 'ROTTERDAM', 'in_transit'],
      ['2026-03-01T02:00:00', '在ROTTERDAM (NL)卸船', 'ROTTERDAM', 'in_transit'],
      ['2026-02-10T11:00:00', '目前位于新加坡附近，预计2.27到达鹿特丹港口', undefined, 'in_transit'],
      ['2026-01-30T20:00:00', '在NINGBO, CHINA (CN)装船', 'NINGBO', 'in_transit'],
      ['2026-01-28T17:30:00', '1.28装柜 预计1.30开船，联系电话13800000000', '宁波', 'in_transit'],
      ['2026-01-26T18:15:00', '出仓', '深圳', 'in_transit'],
      ['2026-01-25T00:00:00', '入仓', '深圳', 'accepted'],
    ]);
    // Only the vessel's position, which the staff write in China, has an instant.
    expect(result.events!.filter((event) => event.time).map((event) => [event.description, event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['目前位于新加坡附近，预计2.27到达鹿特丹港口', '2026-02-10T11:00:00+08:00', 'Asia/Shanghai', 'carrier'],
    ]);
    // A day without an hour is midnight again, and the platform's own step, to the second, stays as it stands.
    expect(yinghuiClock('2026-02-27T16:00:00', '在ROTTERDAM (NL)卸船')).toEqual({ local_time: '2026-02-28T00:00:00' });
    expect(yinghuiClock('2026-01-25T09:20:30', '进入分拨中心')).toEqual({ local_time: '2026-01-25T09:20:30' });
    expect(JSON.stringify(result)).not.toMatch(/REF-0000|YH0000000000|12\.000/);
    expect(result).not.toHaveProperty('signed_by');
  });

  it('keeps who took the parcel and the courier\'s contact, and reads the stage without them', () => {
    const named = fixture('record.xml').replace('place="BERLIN" intro="已签收"', 'place="BERLIN" intro="已签收，签收人：Jane Example"')
      .replace('intro="即将交付"', 'intro="即将交付，派送员John Example，电话13800000000"');
    const result = parseYinghui(named, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: '已签收，签收人：Jane Example', signed_by: 'Jane Example' });
    expect(result.events![1]).toMatchObject({ description: '即将交付，派送员John Example，电话13800000000', stage: 'out_for_delivery' });
    // A row that only names a person is kept, and leaves the parcel's stage as the rows under it set it.
    const alone = parseYinghui(fixture('record.xml').replace('<trackitem index="trackitem_0_0"',
      '<trackitem index="trackitem_0_x" sdate="2026-03-06 14:25:00" manual="0" place="" intro="签收人：Jane Example" />\n<trackitem index="trackitem_0_0"'), NUMBER);
    expect(alone).toMatchObject({ current_stage: 'delivered', signed_by: 'Jane Example' });
    expect(alone.events![0]).toMatchObject({ description: '签收人：Jane Example' });
    expect(alone.events![0]).not.toHaveProperty('stage');
  });

  it('takes the record’s own signed-for status when nobody can read its newest row', () => {
    const unread = (name: string) => parseYinghui(fixture('record.xml').replaceAll('intro="已签收"', 'intro="Synthetischer Vermerk"')
      .replace('trackstatusname="已签收"', `trackstatusname="${name}"`), NUMBER);
    for (const name of ['签收', '已签收']) {
      expect(unread(name), name).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map', status: 'delivered' });
      expect(unread(name).events![0], name).not.toHaveProperty('stage');
    }
    // Another status leaves the newest row that has a stage.
    expect(unread('转运中')).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('follows a number the tracker knows as the changed or partner number under its own waybill', () => {
    const changed = fixture('record.xml').replace('newbillid="YHGJWL9999S998"', 'newbillid="YHGJWL9999S990"');
    expect(parseYinghui(changed, 'YHGJWL9999S990')).toMatchObject({ canonical_tracking_number: NUMBER });
    expect(() => parseYinghui(fixture('record.xml'), 'YHGJWL9999S990')).toThrow('another number');
    // The tracker also finds a record by its corporate waybill: that number is the one asked, under the record's own waybill.
    expect(parseYinghui(fixture('record.xml'), 'YH0000000000')).toMatchObject({ canonical_tracking_number: NUMBER });
  });

  it('names the partner whose own layout the partner\'s number has, and nobody for another number', () => {
    const partner = (transbillid: string, asked = NUMBER) => parseYinghui(fixture('record.xml')
      .replace(`transbillid="${NUMBER}"`, `transbillid="${transbillid}"`), asked);
    expect(partner('1Z0000000000000000')).toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: '1Z0000000000000000' });
    // Asked by the partner's number, the record leads to the waybill and hands nothing on.
    expect(partner('1Z0000000000000000', '1Z0000000000000000')).toMatchObject({ canonical_tracking_number: NUMBER });
    for (const [transbillid, asked] of [[NUMBER, NUMBER], ['1400000002', NUMBER], ['YHGJWL9999S990', NUMBER], ['', NUMBER],
      ['1Z0000000000000000', '1Z0000000000000000']] as const) {
      expect(partner(transbillid, asked), transbillid).not.toHaveProperty('delivery_tracking_number');
      expect(partner(transbillid, asked), transbillid).not.toHaveProperty('delivery_carrier');
    }
  });

  it('reads a track without a partner number as not found and an empty record as a lost session', async () => {
    expect(() => parseYinghui(fixture('not-found.xml'), 'YHGJWL9999S997')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYinghui(fixture('empty.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseYinghui(bare, NUMBER)).toThrow(NoHistoryError);
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new YinghuiTracker({
      fetcher: vi.fn<typeof fetch>().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
    }).fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(page(undefined, null))).rejects.toMatchObject({ kind: 'schema', message: expect.stringContaining('no tracking session') });
    await expect(run(page(fixture('list.html').replace(NUMBER, 'YHGJWL9999S990')))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(run(page('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(new Response('', { status: 302, headers: { location: '/login' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(page(), xml(fixture('empty.xml')))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('takes a waybill as letters and digits, and detection names Yinghui for its own layout', () => {
    expect(normalizeYinghuiNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    expect(() => normalizeYinghuiNumber('YHGJWL')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'yinghui', confidence: 'high' });
    expect(detectCarrierMatch('YHGJWL9999A998').carrier).not.toBe('yinghui');
    const recognize = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).recognize!;
    expect(recognize).toBeTypeOf('function');
  });

  it('maps every listed wording, and lists each row by its form', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    }
    expect(yinghuiForm('在HAMBURG (DE)靠泊')).toBe('在…靠泊');
    expect(yinghuiForm('预计2026/01/30 00:00:00离港')).toBe('预计…');
    expect(yinghuiForm('1.30已开船 目前位于宁波附近')).toBe('…已开船…');
    expect(yinghuiForm('尝试DHL投递——地址不详')).toBe('尝试DHL投递——…');
    // The day the vessel is expected to leave or arrive is a forecast, whatever its layout.
    for (const description of ['预计2026/01/30 00:00:00离港', '预计2.27到达鹿特丹港口']) {
      expect(yinghuiStage(description), description).toBeNull();
      expect(statusMapAnswer({ carrier: 'yinghui', description }), description).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    }
    expect(yinghuiStage('货物已到港')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(kingtransWording('已到仓，司机张三，电话13800000000')).toBe('已到仓');
    expect(statusMap.stage(null, '货物已到港，联系电话13800000000')).toBe('in_transit');
    expect(kingtransSigner('签收人：已签收')).toBe('');
  });
});
