import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HUAWEI_YINXIANG_ORIGIN, HuaweiYinxiangTracker } from './adapter.js';
import { normalizeHuaweiYinxiangNumber, parseHuaweiYinxiang } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { huaweiYinxiangStage, statusMap } from './status.js';

// Made-up numbers: no Huawei Yinxiang number is public.
const NUMBER = 'HWYX0000000001';
const UNKNOWN = 'HWYX0000000009';
const PARTNER = '7000000000000018';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });

describe('Huawei Yinxiang tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new HuaweiYinxiangTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' hwyx 0000 0000 01 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://hwyx.kingtrans.net/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${HUAWEI_YINXIANG_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${HUAWEI_YINXIANG_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'huawei-yinxiang', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s record newest first on wall clocks, with the line and the destination', () => {
    const result = parseHuaweiYinxiang(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered to your community mailbox, parcel locker or apartment/condo mailbox', last_update: null, last_update_local: '2026-04-09T15:12:00', expected_delivery: null,
      service_name: '加拿大专线', destination_country: 'CA' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // The repeated row is read once.
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-04-09T15:12:00', 'Delivered to your community mailbox, parcel locker or apartment/condo mailbox', 'TORONTO ON', 'delivered'],
      ['2026-04-09T08:26:00', 'Item out for delivery', 'TORONTO ON', 'out_for_delivery'],
      ['2026-04-08T22:40:00', 'Item processed', 'MISSISSAUGA ON', 'in_transit'],
      ['2026-04-07T13:05:00', 'Received by Canada Post', 'VANCOUVER BC', null],
      ['2026-04-06T18:30:00', '清关完成', 'VANCOUVER', 'in_transit'],
      ['2026-04-04T02:15:00', '航班已起飞', '广州', 'in_transit'],
      ['2026-04-03T16:00:00', '已出仓', '广州', 'in_transit'],
      ['2026-04-02T10:47:33', '已入库', '广州', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`REF-0000|0\\.850|${PARTNER}`));
  });

  it('keeps the stage of the newest row the shared rules read under rows they do not', () => {
    const older = fixture('record.xml').split('\n').filter((row) => !/trackitem_0_[0-2]"/.test(row)).join('\n')
      .replace('trackstatusname="签收"', 'trackstatusname="转运中"').replace(/航班已(?:抵达|起飞)|已出仓/g, '已入仓');
    expect(parseHuaweiYinxiang(older, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Received by Canada Post' });
  });

  it('follows the partner\'s number the record holds to the waybill', () => {
    expect(parseHuaweiYinxiang(fixture('record.xml'), PARTNER)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(() => parseHuaweiYinxiang(fixture('record.xml'), UNKNOWN)).toThrow('another number');
  });

  it('reads a track without a partner number as not found and an empty record as a lost session', () => {
    expect(() => parseHuaweiYinxiang(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHuaweiYinxiang(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHuaweiYinxiang(fixture('empty.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseHuaweiYinxiang(bare, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseHuaweiYinxiang(fixture('record.xml').replace('2026-04-09 15:12:00" place', '2026-04-31 15:12:00" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new HuaweiYinxiangTracker({
      fetcher: vi.fn<typeof fetch>().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
    }).fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(page(undefined, null))).rejects.toMatchObject({ kind: 'schema', message: expect.stringContaining('no tracking session') });
    await expect(run(page(fixture('list.html').replace(NUMBER, UNKNOWN)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(run(page('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(new Response('', { status: 302, headers: { location: '/login' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(new Response('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(page(), xml(fixture('empty.xml')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(page(), xml(fixture('not-found.xml').replace(UNKNOWN, NUMBER)))).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('takes a waybill as letters and digits, without a request for anything else', async () => {
    expect(normalizeHuaweiYinxiangNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['HW01', 'HWABCDEFGH', `HW${'1'.repeat(40)}`, 'HWYX0000/000001']) {
      expect(() => normalizeHuaweiYinxiangNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new HuaweiYinxiangTracker({ fetcher }).fetch('HW01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'huawei-yinxiang', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the wordings statuses.json records, on any flight day and airport, and leaves the rest to the shared rules', () => {
    for (const entry of statuses.entries as { wording: string; stage?: string }[]) {
      expect(statusMap.stage(null, entry.wording.toLowerCase()), entry.wording).toBe(entry.stage);
      if (entry.stage) expect(huaweiYinxiangStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      else expect(statusMapAnswer({ carrier: 'huawei-yinxiang', providerCode: null, description: entry.wording })).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(huaweiYinxiangStage('货物已抵 XXA 中转，换乘二程，预计 3月4日 08:05 起飞，续飞 XXB；漏接自动改配 Arrived XXA transit, connecting, est. dep Mar.04 08:05 to XXB; auto-rebook if missed.'))
      .toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The staff type the day in another layout from one week to the next, and can add a phone after it.
    for (const [zh, en] of [['3.4', 'Mar.04'], ['3/4', 'Mar. 4th'], ['3-4', 'March 4'], ['3月4日', 'March 4th'], ['2026-03-04', 'Mar 4']] as const) {
      expect(huaweiYinxiangStage(`航班预计 ${zh} 起飞 Flight estimated departure on ${en}`), zh).toBeNull();
      expect(huaweiYinxiangStage(`航班预计 ${zh} 起飞 Flight estimated departure on ${en}，联系电话13800000000`), zh).toBeNull();
      expect(huaweiYinxiangStage(`货物已抵 XXA 中转，换乘二程，预计 ${zh} 08:05 起飞，续飞 XXB；漏接自动改配 Arrived XXA transit, connecting, est. dep ${en} 08:05 to XXB; auto-rebook if missed.`), zh)
        .toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    expect(huaweiYinxiangStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(huaweiYinxiangStage('Received by Canada Post')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });

  it('keeps a courier\'s name and phone in a row\'s words, and reads its stage without them', () => {
    const result = parseHuaweiYinxiang(fixture('record.xml')
      .replace('intro="Item out for delivery"', 'intro="Item out for delivery，派送员Jane Example，电话13800000000"'), NUMBER);
    expect(result.events![1]).toMatchObject({ description: 'Item out for delivery，派送员Jane Example，电话13800000000', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'huawei-yinxiang', providerCode: null, description: '航班预计 3.4 起飞 Flight estimated departure on Mar.04，联系电话13800000000' }))
      .toMatchObject({ kind: 'intentional_gap' });
  });
});
