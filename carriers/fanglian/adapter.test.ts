import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, FANGLIAN_ORIGIN, FanglianTracker } from './adapter.js';
import { normalizeFanglianNumber, parseFanglian } from './parser.js';
import { fanglianStage, statusMap } from './status.js';

// Made-up numbers: no Fanglian number is public.
const NUMBER = 'FL0000000001';
const UNKNOWN = 'FL0000000009';
const PARTNER = '40000000002';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });

describe('Fanglian International Logistics tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new FanglianTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' fl 0000 0000 01 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://flqq.kingtrans.cn/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${FANGLIAN_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${FANGLIAN_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'fanglian', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s record newest first on wall clocks, with the line and the destination', () => {
    const result = parseFanglian(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered to consignee', last_update: null, last_update_local: '2026-08-19T18:25:00', expected_delivery: null,
      service_name: '中东专线', destination_country: 'AE' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-08-19T18:25:00', 'Delivered to consignee', 'DUBAI', 'delivered'],
      ['2026-08-19T10:40:00', 'With delivery courier', 'DUBAI', null],
      ['2026-08-18T21:05:00', 'Received at facility', 'DUBAI', 'in_transit'],
      ['2026-08-17T09:00:00', '清关完成', 'DUBAI', 'in_transit'],
      ['2026-08-15T04:30:00', '航班已起飞', '广州', 'in_transit'],
      ['2026-08-14T20:10:00', '已出仓', '广州', 'in_transit'],
      ['2026-08-14T11:47:52', '已入库', '广州', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`REF-0000|3\\.750|${PARTNER}`));
  });

  it('keeps the stage of the newest row the shared rules read under a row they do not', () => {
    const older = fixture('record.xml').split('\n').filter((row) => !row.includes('"trackitem_0_0"')).join('\n');
    expect(parseFanglian(older.replace('trackstatusname="签收"', 'trackstatusname="转运中"'), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'With delivery courier' });
    // The record's own word for signed for stands over a row nobody can read.
    expect(parseFanglian(older, NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'With delivery courier' });
  });

  it('follows the partner\'s number the record holds to the waybill', () => {
    expect(parseFanglian(fixture('record.xml'), PARTNER)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(() => parseFanglian(fixture('record.xml'), UNKNOWN)).toThrow('another number');
  });

  it('reads a track without a partner number as not found and an empty record as a lost session', () => {
    expect(() => parseFanglian(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFanglian(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFanglian(fixture('empty.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseFanglian(bare, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseFanglian(fixture('record.xml').replace('2026-08-19 18:25:00" place', '2026-02-30 18:25:00" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new FanglianTracker({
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
    expect(normalizeFanglianNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['FL01', 'FLABCDEFGH', `FL${'1'.repeat(40)}`, 'FL0000/000001']) {
      expect(() => normalizeFanglianNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new FanglianTracker({ fetcher }).fetch('FL01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'fanglian', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps no wording of its own and leaves a row the shared rules do not read without a stage', () => {
    expect(fanglianStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(fanglianStage('With delivery courier')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
