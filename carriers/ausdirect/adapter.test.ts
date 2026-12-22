import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AUSDIRECT_ORIGIN, AusdirectTracker } from './adapter.js';
import { normalizeAusdirectNumber, parseAusdirect } from './parser.js';
import { ausdirectStage, statusMap } from './status.js';

// Made-up numbers: no Ausdirect number is public.
const NUMBER = 'AUD0000000001';
const UNKNOWN = 'AUD0000000009';
const PARTNER = 'AP0000000017';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });
// Without the list page's session, Ausdirect's record request answers a platform error page.
const error = () => new Response(fixture('no-session.json'), { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });

describe('Ausdirect tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new AusdirectTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' aud 0000 0000 01 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://ausdirect.kingtrans.net/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${AUSDIRECT_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${AUSDIRECT_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ausdirect', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s record newest first on wall clocks, with the line and the destination', () => {
    const result = parseAusdirect(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-11-03T14:05:00', expected_delivery: null,
      service_name: '澳洲空运双清', destination_country: 'AU' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // The repeated row is read once.
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-11-03T14:05:00', 'Delivered', 'MELBOURNE VIC', 'delivered'],
      ['2026-11-03T06:50:00', 'Onboard for delivery', 'MELBOURNE VIC', 'out_for_delivery'],
      ['2026-11-02T19:00:00', 'Item processed at facility', 'SYDNEY NSW', 'in_transit'],
      ['2026-10-31T15:30:00', '清关完成', 'SYDNEY', 'in_transit'],
      ['2026-10-30T08:10:00', '航班已抵达', 'SYDNEY', 'in_transit'],
      ['2026-10-29T01:25:00', '航班已起飞', '深圳', 'in_transit'],
      ['2026-10-28T17:40:00', '已出仓', '深圳', 'in_transit'],
      ['2026-10-27T12:03:18', '已入库', '深圳', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`REF-0000|12\\.400|${PARTNER}`));
  });

  it('keeps the stage of the newest row the shared rules read under rows they do not', () => {
    const older = fixture('record.xml').split('\n').filter((row) => !/trackitem_0_[0-3]"/.test(row)).join('\n')
      .replace('trackstatusname="签收"', 'trackstatusname="转运中"').replace(/航班已(?:抵达|起飞)|已出仓/g, '已入仓');
    expect(parseAusdirect(older, NUMBER)).toMatchObject({ current_stage: 'accepted', last_status_text: '已入仓' });
  });

  it('follows the partner\'s number the record holds to the waybill', () => {
    expect(parseAusdirect(fixture('record.xml'), PARTNER)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(() => parseAusdirect(fixture('record.xml'), UNKNOWN)).toThrow('another number');
  });

  it('reads a track without a partner number as not found and the error page without the session as a failure', () => {
    expect(() => parseAusdirect(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAusdirect(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAusdirect(fixture('no-session.json'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseAusdirect(bare, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseAusdirect(fixture('record.xml').replace('2026-11-03 14:05:00" place', '2026-11-31 14:05:00" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new AusdirectTracker({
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
    expect(normalizeAusdirectNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['AUD01', 'AUDABCDEFGH', `AUD${'1'.repeat(40)}`, 'AUD0000/000001']) {
      expect(() => normalizeAusdirectNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new AusdirectTracker({ fetcher }).fetch('AUD01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'ausdirect', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps no wording of its own and leaves a row the shared rules do not read without a stage', () => {
    expect(ausdirectStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(ausdirectStage('已入仓')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
