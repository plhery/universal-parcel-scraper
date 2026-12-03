import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { JAS_FBG_TRACKER, jasFbgFormFields, normalizeJasFbgNumber, parseJasFbg } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const UNKNOWN = '9999999901';
const NUMBER = '0000000001';
const STATUS = /(<span id="ctl00_contentPlaceHolder_lbCurrentStatus"[^>]*>)[^<]*</;
const reply = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The tracker: the form for a GET, then the given answer for the posted form. */
const tracker = (answer: (body: URLSearchParams) => Response) => vi.fn<typeof fetch>().mockImplementation(async (_url, init) => (
  init?.method === 'POST' ? answer(new URLSearchParams(String(init.body))) : reply(missing)));

describe('JAS-FBG', () => {
  it('reads the history newest first as wall clocks, once each, staged by its words', () => {
    const result = parseJasFbg(found, NUMBER);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-03T12:31:00', 'Doręczona', 'delivered'],
      ['2026-03-03T07:55:00', 'Wydana do doręczenia', undefined],
      ['2026-03-03T06:10:00', 'W drodze', 'in_transit'],
      ['2026-03-02T16:40:00', 'Przyjęta na magazyn', undefined],
      ['2026-03-02T09:14:05', 'Przyjęta do realizacji', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Doręczona', last_update: null, last_update_local: '2026-03-03T12:31:00', expected_delivery: null });
    expect(result.events!.every((event) => !('time' in event))).toBe(true);
  });

  it('keeps a newest-first table in its order and reads a status without history from the current one', () => {
    const table = /<table>\s*(<tr[\s\S]*<\/tr>)\s*<\/table>/.exec(found.slice(found.indexOf('ctl00_contentPlaceHolder_isData')))![1]!;
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([row]) => row);
    const reversed = found.replace(table, [...rows].reverse().join('\n'));
    expect(rows).toHaveLength(6);
    expect(reversed.indexOf('Doręczona</span>\n')).toBeLessThan(reversed.indexOf('Przyjęta do realizacji'));
    expect(parseJasFbg(reversed, NUMBER).events!.map((event) => event.description)).toEqual(
      parseJasFbg(found, NUMBER).events!.map((event) => event.description));
    const alone = missing.replace('value="9999999901"', `value="${NUMBER}"`).replace(STATUS, '$1W drodze<');
    expect(parseJasFbg(alone, NUMBER)).toMatchObject({ status: 'in_transit', last_update_local: '2026-12-03T08:47:48',
      events: [{ local_time: '2026-12-03T08:47:48', description: 'W drodze' }] });
  });

  it('reads the page before a search, for the whole number, as not found and refuses other pages', () => {
    expect(() => parseJasFbg(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJasFbg(missing, '9999999902')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJasFbg(found, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJasFbg(found.replace('2026-03-02 16:40:00', '02.03.2026 16:40'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseJasFbg(found.replace('2026-03-02 16:40:00', '2026-02-30 16:40:00'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseJasFbg(missing.replace('ctl00_contentPlaceHolder_lbCurrentStatus', 'status'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseJasFbg('<html><title>Server maintenance</title></html>', UNKNOWN)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseJasFbg('<html><head><title>Just a moment...</title></head></html>', UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('posts the page\'s own state back with the number and the search button', () => {
    const fields = jasFbgFormFields(missing, ' 99999 99901 ');
    expect(fields.get('ctl00$searchPlaceHolder$tbWayBillNo')).toBe(UNKNOWN);
    expect(fields.get('ctl00$searchPlaceHolder$btSearch')).toBe('Szukaj');
    expect(fields.get('__VIEWSTATE')).toMatch(/^\/wEPDw/);
    expect(fields.get('__VIEWSTATEGENERATOR')).toBe('73BBAC6A');
    expect([...fields.keys()]).toEqual(['ctl00_ScriptManager1_HiddenField', '__EVENTTARGET', '__EVENTARGUMENT', '__VIEWSTATE',
      '__VIEWSTATEGENERATOR', 'ctl00$searchPlaceHolder$tbWayBillNo', 'ctl00$searchPlaceHolder$btSearch']);
    expect(() => jasFbgFormFields(missing.replace('action="./pubtracing.aspx"', 'action="https://example.com/"'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => jasFbgFormFields(missing.replace(/name="__VIEWSTATE" id="__VIEWSTATE" value="[^"]*"/, 'name="__VIEWSTATE" value=""'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(normalizeJasFbgNumber('ab12 3456')).toBe('AB123456');
    for (const number of ['12345', 'ABCDEFGH', '12345;6789']) expect(() => normalizeJasFbgNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('asks the form, posts the number and reads the answer', async () => {
    const fetcher = tracker((body) => reply(missing.replace('value="9999999901"', `value="${body.get('ctl00$searchPlaceHolder$tbWayBillNo')}"`)));
    const jas = adapter(environment(fetcher));
    await expect(jas.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method, init?.redirect])).toEqual([
      [JAS_FBG_TRACKER, 'GET', 'manual'], [JAS_FBG_TRACKER, 'POST', 'manual']]);
    expect(fetcher.mock.calls[1]![1]!.headers).toMatchObject({ 'Content-Type': 'application/x-www-form-urlencoded', Referer: JAS_FBG_TRACKER });
    await expect(jas.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(adapter(environment(tracker(() => reply(found)))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(jas.track({ number: '12345' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('never reads a redirect, a missing page, a throttle or another number\'s page as a missing parcel', async () => {
    const cases: [string, () => Response, string][] = [
      ['error redirect', () => reply('', 302, { Location: '/ErrorPage.aspx' }), 'transport'],
      ['missing page', () => reply('<html>Not found</html>', 404), 'transport'],
      ['throttle', () => reply('', 429), 'rate_limited'],
      ['server error', () => reply('<html>Server Error</html>', 500), 'indeterminate'],
      ['another number', () => reply(missing), 'indeterminate'],
    ];
    for (const [name, answer, kind] of cases) {
      await expect(adapter(environment(tracker(answer))).track({ number: '9999999902' }), name).rejects.toMatchObject({ kind });
    }
    const blocked = vi.fn<typeof fetch>().mockImplementation(async () => reply('', 302, { Location: '/ErrorPage.aspx' }));
    await expect(adapter(environment(blocked)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    expect(blocked.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
});
