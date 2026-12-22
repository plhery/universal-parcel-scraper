import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, EMA_ORIGIN, EmaTracker } from './adapter.js';
import { normalizeEmaNumber, parseEma } from './parser.js';
import { emaStage, statusMap } from './status.js';

// Made-up numbers: no EMA number is public.
const NUMBER = 'EMA0000000001';
const UNKNOWN = 'EMA0000000009';
const PARTNER = '1000000002';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });
// Without the list page's session, EMA's record request answers a platform error page.
const error = () => new Response(fixture('no-session.json'), { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });

describe('EMA Logistics tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new EmaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' ema 0000 0000 01 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://ema56.kingtrans.net/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${EMA_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${EMA_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ema-logistics', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s record newest first on wall clocks, with the line and the destination', () => {
    const result = parseEma(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Picked up by the recipient', last_update: null, last_update_local: '2026-10-14T15:40:00', expected_delivery: null,
      service_name: '俄罗斯陆运专线', destination_country: 'RU' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // The repeated row is read once.
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-10-14T15:40:00', 'Picked up by the recipient', 'MOSCOW', 'delivered'],
      ['2026-10-13T11:25:00', 'Ready for pickup at pickup point', 'MOSCOW', 'ready_for_pickup'],
      ['2026-10-12T08:00:00', 'Arrived at sorting center', 'MOSCOW', 'in_transit'],
      ['2026-10-11T19:30:00', '已交CDEK派送', 'MOSCOW', null],
      ['2026-10-10T16:00:00', '已到达莫斯科仓库', 'MOSCOW', 'in_transit'],
      ['2026-10-08T10:00:00', '清关完成', '霍尔果斯', 'in_transit'],
      ['2026-10-03T22:00:00', '车辆已发出', '广州', null],
      ['2026-10-03T18:00:00', '已出仓', '广州', 'in_transit'],
      ['2026-10-02T14:22:09', '已入库', '广州', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`REF-0000|6\\.400|${PARTNER}`));
  });

  it('keeps the stage of the newest row the shared rules read under rows they do not', () => {
    const older = fixture('record.xml').split('\n').filter((row) => !/"trackitem_0_[0-2]"/.test(row)).join('\n')
      .replace('trackstatusname="签收"', 'trackstatusname="转运中"').replace(/航班已(?:抵达|起飞)|已出仓/g, '已入仓');
    expect(parseEma(older, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: '已交CDEK派送' });
  });

  it('follows the partner\'s number the record holds to the waybill', () => {
    expect(parseEma(fixture('record.xml'), PARTNER)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(() => parseEma(fixture('record.xml'), UNKNOWN)).toThrow('another number');
  });

  it('reads a track without a partner number as not found and the error page without the session as a failure', () => {
    expect(() => parseEma(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEma(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEma(fixture('no-session.json'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseEma(bare, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseEma(fixture('record.xml').replace('2026-10-14 15:40:00" place', '2026-02-30 15:40:00" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new EmaTracker({
      fetcher: vi.fn<typeof fetch>().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
    }).fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(page(undefined, null))).rejects.toMatchObject({ kind: 'schema', message: expect.stringContaining('no tracking session') });
    await expect(run(page(fixture('list.html').replace(NUMBER, UNKNOWN)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(run(page('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(new Response('', { status: 302, headers: { location: '/login' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(new Response('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(page(), error())).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(page(), xml(fixture('not-found.xml').replace(UNKNOWN, NUMBER)))).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('takes a waybill as letters and digits, without a request for anything else', async () => {
    expect(normalizeEmaNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['EMA01', 'EMAABCDEFG', `EMA${'1'.repeat(40)}`, 'EMA0000/000001']) {
      expect(() => normalizeEmaNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new EmaTracker({ fetcher }).fetch('EMA01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'ema-logistics', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps no wording of its own and leaves a row the shared rules do not read without a stage', () => {
    expect(emaStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(emaStage('已交CDEK派送')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
