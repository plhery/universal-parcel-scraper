import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JIAHAO_ORIGIN, JiahaoTracker } from './adapter.js';
import { normalizeJiahaoNumber, parseJiahao } from './parser.js';
import { jiahaoStage, statusMap } from './status.js';

// Made-up numbers: no Jiahao number is public.
const NUMBER = 'JH0000000001';
const UNKNOWN = 'JH0000000009';
const PARTNER = '1Z0000000000000002';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; Secure; HttpOnly';
const page = (body = fixture('list.html'), cookie: string | null = SESSION) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html;charset=utf-8', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const xml = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' } });
// Without the list page's session, Jiahao's record request answers a platform error page.
const error = () => new Response(fixture('no-session.json'), { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });

describe('Jiahao International tracking lookup', () => {
  it('posts the number to the list page, then asks for its record in the session that page opened', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(fixture('record.xml')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new JiahaoTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' jh 0000 0000 01 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [listUrl, listInit] = fetcher.mock.calls[0]!;
    expect(String(listUrl)).toBe('https://jiahao.kingtrans.cn/WebTrack?action=list');
    expect(String(listUrl)).toBe(`${JIAHAO_ORIGIN}/WebTrack?action=list`);
    expect(listInit).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(listInit!.body)))).toEqual(
      { bills: NUMBER, istrack: 'false', language: 'zh', zhongXingTrackMaxNum: '10' });
    const [recordUrl, recordInit] = fetcher.mock.calls[1]!;
    expect(String(recordUrl)).toBe(`${JIAHAO_ORIGIN}/WebTrack?action=repeat`);
    expect(recordInit).toMatchObject({ method: 'POST', headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(Object.fromEntries(new URLSearchParams(String(recordInit!.body)))).toEqual(
      { billids: NUMBER, indexes: '0', billid: NUMBER, isRepeat: 'no', language: 'zh' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'jiahao', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s record newest first on wall clocks, with the line and the destination', () => {
    const result = parseJiahao(fixture('record.xml'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'DELIVERED', last_update: null, last_update_local: '2026-03-21T14:05:00', expected_delivery: null,
      service_name: '美国UPS专线', destination_country: 'US' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // The repeated row is read once.
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-03-21T14:05:00', 'DELIVERED', 'ATLANTA GA US', 'delivered'],
      ['2026-03-21T08:47:00', 'Out For Delivery Today', 'ATLANTA GA US', 'out_for_delivery'],
      ['2026-03-20T23:12:00', 'Arrival Scan', 'ATLANTA GA US', 'in_transit'],
      ['2026-03-19T06:30:00', 'Departed from Facility', 'LOUISVILLE KY US', 'in_transit'],
      ['2026-03-18T10:00:00', '已交UPS派送', 'LOS ANGELES', null],
      ['2026-03-17T20:15:00', '清关完成', 'LOS ANGELES', 'in_transit'],
      ['2026-03-15T03:40:00', '航班已起飞', '广州', 'in_transit'],
      ['2026-03-14T18:20:00', '已出仓', '广州', 'in_transit'],
      ['2026-03-13T11:08:27', '已入库', '广州', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`REF-0000|2\\.300|${PARTNER}`));
  });

  it('keeps the stage of the newest row the shared rules read under rows they do not', () => {
    const older = fixture('record.xml').split('\n').filter((row) => !/"trackitem_0_[0-3]"/.test(row)).join('\n')
      .replace('trackstatusname="签收"', 'trackstatusname="转运中"').replace(/航班已(?:抵达|起飞)|已出仓/g, '已入仓');
    expect(parseJiahao(older, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: '已交UPS派送' });
  });

  it('follows the partner\'s number the record holds to the waybill', () => {
    expect(parseJiahao(fixture('record.xml'), PARTNER)).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(() => parseJiahao(fixture('record.xml'), UNKNOWN)).toThrow('another number');
  });

  it('reads a track without a partner number as not found and the error page without the session as a failure', () => {
    expect(() => parseJiahao(fixture('not-found.xml'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJiahao(fixture('not-found.xml'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJiahao(fixture('no-session.json'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const bare = fixture('record.xml').replace(/<trackitem [^>]*\/>\s*/g, '');
    expect(() => parseJiahao(bare, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseJiahao(fixture('record.xml').replace('2026-03-21 14:05:00" place', '2026-02-30 14:05:00" place'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('refuses a list page without the session, with another number or behind a check, and a moved route', async () => {
    const run = (first: Response, second = xml(fixture('record.xml'))) => new JiahaoTracker({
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
    expect(normalizeJiahaoNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const number of ['JH01', 'JHABCDEFGH', `JH${'1'.repeat(40)}`, 'JH0000/000001']) {
      expect(() => normalizeJiahaoNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new JiahaoTracker({ fetcher }).fetch('JH01')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'jiahao', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps no wording of its own and leaves a row the shared rules do not read without a stage', () => {
    expect(jiahaoStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(jiahaoStage('已交UPS派送')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
