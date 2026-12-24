import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, normalizeOneExpressNumber, ONE_EXPRESS_CAPTCHA, ONE_EXPRESS_PAGE, OneExpressTracker, oneExpressRefusedCode, parseOneExpress } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { oneExpressStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The number and the clocks of the result page are invented; EMS's public sample is what the not-found page answers.
const PARCEL = 'ZZ000000000001';
const UNKNOWN = 'EB865157741CN';
const READ_AT = Date.parse('2026-10-12T00:00:00Z');
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const PICTURE = readFileSync(new URL('./fixtures/captcha-9846.png', import.meta.url));
const withPartner = (number: string) => page('found').replace('暂未更新', number);
const withRow = (clock: string, text: string) => page('found').replace('</tr>\n</tr></table>', `</tr><tr><td><div align="center">${clock}</div></td><td><div align="center">${text}</div></td></tr></table>`);

/** A tracker that hands out pictures, each in a session of its own, and answers the form, accepting one code. */
function site(options: { page?: string; accepted?: string; number?: string } = {}) {
  let session = 0;
  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url), headers = new Headers(init?.headers);
    expect(headers.get('referer')).toBe(ONE_EXPRESS_PAGE);
    if (target === ONE_EXPRESS_CAPTCHA) {
      // A picture is asked without a cookie: it opens the session.
      expect(headers.get('cookie')).toBeNull();
      session += 1;
      const response = new Response(PICTURE, { headers: { 'Content-Type': 'image/png', 'Set-Cookie': `PHPSESSID=synthetic${session}; path=/` } });
      // The cookie jar files a cookie under the address that answered.
      Object.defineProperty(response, 'url', { value: target });
      return response;
    }
    if (target === ONE_EXPRESS_PAGE && init?.method === 'POST') {
      expect(headers.get('cookie')).toBe(`PHPSESSID=synthetic${session}`);
      expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded');
      const form = new URLSearchParams(String(init.body));
      expect([form.get('number'), form.get('act')]).toEqual([options.number ?? PARCEL, 'do']);
      if (form.get('verify') !== (options.accepted ?? '9846')) return new Response(page('refused'));
      return new Response(options.page ?? page('found'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    throw new Error(`unexpected request ${target}`);
  });
}

describe('OneExpress numbers', () => {
  it('takes eight to thirty letters and digits, without spaces or hyphens', () => {
    expect(normalizeOneExpressNumber(' zz0000 0000-0001 ')).toBe(PARCEL);
    for (const other of ['ZZ00001', 'ABCDEFGHIJKLM', `${PARCEL}<b>`, '1'.repeat(31)]) {
      expect(() => normalizeOneExpressNumber(other)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('suggests OneExpress alone for DG and twelve digits, and asks its tracker', () => {
    const number = numbers.records[0]!.number;
    expect(detectCarrierMatch(number)).toEqual({ carrier: 'unknown', confidence: 'low', candidates: ['one-express-au'], preferred: [] });
    expect(recognitionAskedCarriers(number, {})).toEqual(['one-express-au']);
    for (const other of [PARCEL, 'DG99999999980', 'DG9999999999980', 'DH999999999980', 'DG99999999998A']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('one-express-au');
    }
  });
});

describe('OneExpress result page', () => {
  it("dates the rows made in China on China's clock and keeps the label's wall clock, newest first", () => {
    const result = parseOneExpress(page('found'), PARCEL, READ_AT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'CHINA: Arrived at Airport, Awaiting Departure Flight', last_update: '2026-10-11T13:47:19+08:00',
      last_update_local: '2026-10-11T13:47:19', expected_delivery: null });
    expect(result.events!.map((event) => [event.time, event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2026-10-11T13:47:19+08:00', '2026-10-11T13:47:19', 'CN', 'CHINA: Arrived at Airport, Awaiting Departure Flight', 'in_transit'],
      ['2026-10-10T21:03:55+08:00', '2026-10-10T21:03:55', 'CN', 'CHINA: Parcel dispatched from facility', 'in_transit'],
      ['2026-10-07T15:21:06+08:00', '2026-10-07T15:21:06', 'CN', 'CHINA: Processed at origin facility', 'in_transit'],
      [undefined, '2026-10-05T09:12:40', undefined, 'Label Created', 'registered'],
    ]);
    expect(result).not.toHaveProperty('delivery_tracking_number');
    // The label borrows the clock of the scan after it.
    expect(dateLocalClocks('one-express-au', result, READ_AT).events!.at(-1)).toMatchObject({ time: '2026-10-05T09:12:40+08:00', time_zone_basis: 'neighbour' });
  });

  it('keeps the wall clock of a row in a country of several clocks, and of one dated after the lookup', () => {
    const abroad = parseOneExpress(withRow('2026-10-11 20:15:00', 'AUSTRALIA: Arrived at destination airport'), PARCEL, READ_AT);
    expect(abroad.events![0]).toMatchObject({ local_time: '2026-10-11T20:15:00', location: 'AU', stage: 'in_transit' });
    expect(abroad.events![0]).not.toHaveProperty('time');
    expect(abroad).toMatchObject({ last_update: null, last_update_local: '2026-10-11T20:15:00' });
    const ahead = parseOneExpress(withRow('2026-10-13 20:15:00', 'CHINA: Parcel dispatched from facility'), PARCEL, READ_AT);
    expect(ahead.events![0]).not.toHaveProperty('time');
  });

  it("reports the delivering carrier's number, and the carrier when detection is sure of it", () => {
    expect(parseOneExpress(withPartner(UNKNOWN), PARCEL, READ_AT)).toMatchObject({ delivery_carrier: 'china-post', delivery_tracking_number: UNKNOWN });
    const unsure = parseOneExpress(withPartner('000000000000'), PARCEL, READ_AT);
    expect(unsure).toMatchObject({ delivery_tracking_number: '000000000000' });
    expect(unsure).not.toHaveProperty('delivery_carrier');
    expect(parseOneExpress(withPartner(PARCEL), PARCEL, READ_AT)).not.toHaveProperty('delivery_tracking_number');
  });

  it('records each text the page showed with a stage, with or without the country ahead of it', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording))).toBe(entry.stage);
      expect(oneExpressStage(`CHINA: ${entry.wording}`)).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(oneExpressStage('AUSTRALIA: Delivered')).toMatchObject({ stage: 'delivered' });
  });

  it('tells an unknown parcel, a refused code, another parcel, a browser check and a changed page apart', () => {
    expect(() => parseOneExpress(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseOneExpress(page('not-found'), PARCEL)).toThrow(expect.objectContaining({ kind: 'schema', message: 'OneExpress answered for another number' }));
    expect(() => parseOneExpress(page('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema', message: 'OneExpress answered for another number' }));
    expect(oneExpressRefusedCode(page('refused'))).toBe(true);
    expect(oneExpressRefusedCode(page('found'))).toBe(false);
    expect(oneExpressRefusedCode(page('not-found'))).toBe(false);
    expect(() => parseOneExpress(page('refused'), PARCEL)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOneExpress('<html><head><title>安全验证</title></head><body></body></html>', PARCEL)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseOneExpress('<html><body>Service Unavailable</body></html>', PARCEL)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOneExpress(page('found').replace('2026-10-07 15:21:06', '2026-02-30 15:21:06'), PARCEL)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOneExpress(page('found').replace(/<tr style="height:20px;"[\s\S]*<\/tr>/, ''), PARCEL)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });
});

describe('OneExpress tracker', () => {
  it('reads the code of the picture that opened the session, and posts the whole number with it', async () => {
    const fetcher = site();
    const tracker = new OneExpressTracker({ fetcher, userAgent: 'SyntheticHost/1.0', solveCaptcha: async () => '9846' });
    expect((await tracker.fetch(PARCEL)).events).toHaveLength(4);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET'])).toEqual([[ONE_EXPRESS_CAPTCHA, 'GET'], [ONE_EXPRESS_PAGE, 'POST']]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
      expect(new Headers(init?.headers).get('user-agent')).toBe('SyntheticHost/1.0');
    }
    await tracker.close();
  });

  it('takes a new picture in a new session after a refused code or an unreadable one, four pictures at most', async () => {
    const answers = ['9845', '984', '9846'];
    const fetcher = site();
    const tracker = new OneExpressTracker({ fetcher, solveCaptcha: async () => answers.shift()! });
    await expect(tracker.fetch(PARCEL)).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher.mock.calls.filter(([url]) => String(url) === ONE_EXPRESS_CAPTCHA)).toHaveLength(3);
    expect(fetcher.mock.calls.filter(([url]) => String(url) === ONE_EXPRESS_PAGE)).toHaveLength(2);
    const refusing = site({ accepted: 'none' });
    const unsolved = new OneExpressTracker({ fetcher: refusing, solveCaptcha: async () => '1234' });
    await expect(unsolved.fetch(PARCEL)).rejects.toMatchObject({ kind: 'challenge', message: 'OneExpress verify code unsolved: 4 refused, 0 unread' });
    await Promise.all([tracker.close(), unsolved.close()]);
  });

  it('reports an unknown parcel as not found, and a refused guest as a challenge', async () => {
    const unknown = new OneExpressTracker({ fetcher: site({ page: page('not-found'), number: UNKNOWN }), solveCaptcha: async () => '9846' });
    await expect(unknown.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const blocked = new OneExpressTracker({ fetcher: vi.fn<typeof fetch>(async () => new Response('Forbidden', { status: 403 })), solveCaptcha: async () => '9846' });
    await expect(blocked.fetch(PARCEL)).rejects.toMatchObject({ kind: 'challenge' });
    const moved = new OneExpressTracker({ fetcher: vi.fn<typeof fetch>(async () => new Response('', { status: 302, headers: { Location: '/' } })), solveCaptcha: async () => '9846' });
    await expect(moved.fetch(PARCEL)).rejects.toMatchObject({ kind: 'transport' });
    await Promise.all([unknown.close(), blocked.close(), moved.close()]);
  });

  it('recognizes a parcel it has rows for, and none it does not know', async () => {
    const environment = { recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null };
    // The shared model reads the picture itself.
    await expect(adapter({ ...environment, fetcher: site() }).recognize!(PARCEL, {})).resolves.toMatchObject({ known: true });
    await expect(adapter({ ...environment, fetcher: site({ page: page('not-found'), number: UNKNOWN }) }).recognize!(UNKNOWN, {})).resolves.toEqual({ known: false });
  }, 30_000);

  it('refuses a number the firm does not issue before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(tracker.track({ number: 'ABC' }, {})).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(tracker.recognize!('ABC', {})).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
