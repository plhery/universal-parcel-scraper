import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseAlbatomiReply, readAlbatomiToken } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const page = fixture('page.html');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(found), ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** A fetcher that serves the page with its session cookies, then the given reply. */
function site(reply: string, status = 200) {
  return vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === PAGE
    ? new Response(page, { status: 200, headers: [['Content-Type', 'text/html; charset=UTF-8'],
      ['Set-Cookie', 'XSRF-TOKEN=eyJpdiI6IlRFU1QifQ%3D%3D; expires=Thu, 03 Dec 2026 08:00:00 GMT; Max-Age=7200; path=/; secure; samesite=lax'], // gitleaks:allow
      ['Set-Cookie', 'albatomi_session=eyJpdiI6IlNFU1NJT04ifQ%3D%3D; expires=Thu, 03 Dec 2026 08:00:00 GMT; Max-Age=7200; path=/; secure; httponly; samesite=lax']] })
    : new Response(reply, { status, headers: { 'Content-Type': 'application/json' } })));
}

describe('Albatomi', () => {
  it('reads the session token from the tracking form', () => {
    expect(readAlbatomiToken(page)).toBe('PageCsrfTokenForTheOfflineTests000000000');
    expect(() => readAlbatomiToken('<html><body>Mentenanta</body></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readAlbatomiToken('<title>Just a moment...</title>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads the status as a summary without a clock, staged by the shared wording rules, and drops the vehicle position', () => {
    expect(parseAlbatomiReply(found, ' test0000000001 ')).toEqual({ status: 'unknown', last_status_text: 'Livrat', last_update: null,
      expected_delivery: null, summary_only: true, events: [] });
    expect(parseAlbatomiReply(withReply({ status: 'In transport spre Italia', position: null }), 'TEST0000000001'))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language', summary_only: true });
    expect(JSON.stringify(parseAlbatomiReply(found, 'TEST0000000001'))).not.toMatch(/44\.42|26\.10|coordinate/);
  });

  it('reads the not-found message as not found, another message as inconclusive and a status-less record as no history', () => {
    expect(() => parseAlbatomiReply(missing, 'ZZ9837465012738')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAlbatomiReply(JSON.stringify({ success: false, message: 'Eroare de server.' }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAlbatomiReply(withReply({ status: null }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseAlbatomiReply(JSON.stringify({ message: 'validation.required', errors: { AWB: ['validation.required'] } }), 'TEST0000000001', 422))
      .toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('refuses replies it cannot read', () => {
    for (const [body, status] of [['<html></html>', 200], ['[]', 200], ['{}', 200], [withReply({ success: 'yes' }), 200],
      [withReply({ status: 7 }), 200], [JSON.stringify({ message: 'Server Error' }), 422]] as const) {
      expect(() => parseAlbatomiReply(body, 'TEST0000000001', status), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseAlbatomiReply('<title>Just a moment...</title>', 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('opens the page, then posts the AWB with the token in its session, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = site(missing);
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz98 3746 5012 738' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([PAGE, LOOKUP]);
    const init = fetcher.mock.calls[1]![1]!;
    expect(init).toMatchObject({ method: 'POST' });
    const headers = new Headers(init.headers);
    expect(headers.get('Cookie')).toBe('XSRF-TOKEN=eyJpdiI6IlRFU1QifQ%3D%3D; albatomi_session=eyJpdiI6IlNFU1NJT04ifQ%3D%3D'); // gitleaks:allow
    expect(headers.get('X-CSRF-TOKEN')).toBe('PageCsrfTokenForTheOfflineTests000000000');
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({ _token: 'PageCsrfTokenForTheOfflineTests000000000',
      AWB: 'ZZ9837465012738' });
    await expect(tracker.recognize!('ZZ9837465012738')).resolves.toEqual({ known: false });
    await expect(adapter(environment(site(withReply({ status: 'In transport spre Italia' })))).recognize!('TEST0000000001'))
      .resolves.toMatchObject({ known: true });
    for (const number of ['TEST;0001', 'ABCDEFGH', 'T1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(adapter(environment(site('', 429))).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(site('{"message":"CSRF token mismatch."}', 419))).track({ number: 'TEST0000000001' }))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
