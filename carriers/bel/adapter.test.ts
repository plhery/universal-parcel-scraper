import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, BEL_ORIGIN, BelTracker } from './adapter.js';
import { normalizeBelNumber, parseBel } from './parser.js';
import { belStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
// A made-up number in BEL's layout, far beyond the serials in use.
const UNKNOWN = 'BEL999999997';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });

describe('BEL tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new BelTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 3).toLowerCase()} ${NUMBER.slice(3)} `, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://8256.kingtrans.cn/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${BEL_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${BEL_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'bel', step: 'direct', outcome: 'ok' }));
    // The adapter's read drops the words BEL writes where a place goes, as the parser does.
    expect(result.events).toEqual(parseBel(fixture('record.xml'), NUMBER).events);
  });

  it('reads the public sample from China to its delivery by CDEK, newest first on wall clocks', () => {
    const result = parseBel(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Вручен', last_update: null, last_update_local: '2023-05-29T12:04:47', expected_delivery: null,
      service_name: '中俄经济', destination_country: 'RU' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    // Thirty-two rows, one of them repeated.
    expect(result.events).toHaveLength(31);
    expect(result.events!.every((event) => event.local_time && !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(result.events!.slice(0, 2).map((event) => [event.description, event.location, event.stage])).toEqual([
      ['Вручен', 'Липецк', 'delivered'], ['Принят на склад до востребования', 'Липецк', 'ready_for_pickup']]);
    expect(result.events!.slice(-9).map((event) => [event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2023-05-13T13:02:36', 'Item is awaiting customs clearance.', 'Moscow', 'customs'],
      ['2023-05-12T15:09:55', 'Закончено таможенное оформление и отправлено в Москву.', 'Русский порт', 'in_transit'],
      ['2023-05-12T03:20:36', 'Создан', null, 'registered'],
      ['2023-05-11T15:02:36', 'Next stop in Moscow.', null, 'in_transit'],
      ['2023-05-11T00:02:36', 'Item was released from customs.', null, 'in_transit'],
      ['2023-05-10T07:02:35', 'Item is awaiting customs clearance.', null, 'customs'],
      ['2023-05-06T18:02:40', 'Item is in transit.', 'Guang Zhou', 'in_transit'],
      ['2023-05-05T19:51:45', 'Order issued', null, 'in_transit'],
      ['2023-05-05T17:47:01', 'Order received', null, 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/REF-0000|0\.600|1429325832/);
  });

  it('leaves CDEK\'s scans on Moscow\'s clock and BEL\'s rows in China on Beijing\'s, for a consumer', () => {
    const events = dateLocalClocks('bel', parseBel(fixture('record.xml'), NUMBER)).events!;
    expect(events[0]).toMatchObject({ time: '2023-05-29T12:04:47+03:00', time_zone: 'Europe/Moscow', time_zone_basis: 'place' });
    expect(events.find((event) => event.location === 'Guang Zhou')).toMatchObject({ time: '2023-05-06T18:02:40+08:00', time_zone: 'Asia/Shanghai' });
  });

  it('follows the delivering carrier\'s number the record holds to BEL\'s own waybill', () => {
    const partner = /transbillid="(\d+)"/.exec(fixture('record.xml'))![1]!;
    expect(parseBel(fixture('record.xml'), partner)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(() => parseBel(fixture('record.xml'), UNKNOWN)).toThrow('another number');
  });

  it('reads a track without a partner number as not found and an empty record as a lost session', async () => {
    expect(() => parseBel(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBel(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBel(fixture('empty.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseBel(bare, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseBel(fixture('record.xml').replace('sdate="2023-05-29 12:04:47" place', 'sdate="2023-02-30 12:04:47" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new BelTracker({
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
    expect(normalizeBelNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['BEL01', 'BELABCDEFG', `BEL${'1'.repeat(40)}`, 'BEL0000/17110']) {
      expect(() => normalizeBelNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new BelTracker({ fetcher }).fetch('BEL01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'bel', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps every listed wording, and leaves others to the shared rules', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(belStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(belStage('Out for delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(belStage('Синтетический статус')).toBeNull();
  });
});
