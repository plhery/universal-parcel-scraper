import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/userAgent.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, GHN_LOOKUP, GHN_VERIFY, GhnTracker, ghnPageUrl, ghnPhoneVerify } from './adapter.js';
import { normalizeGhnCode, parseGhn } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'GZZZZZZ1';
const MOVING = 'GZZZZZZ2';
// Made-up phone digits: no test reaches the site.
const DIGITS = '0042';
const PASS = 'v1.synthetic-pass';
const BROWSER = 'Mozilla/5.0 (SyntheticBrowser)';

type Row = Record<string, unknown>;
type Reply = Row & { data: Row & { order_info: Row; tracking_logs: Row[] } };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, change: (reply: Reply) => void) => {
  const reply = fixture(name);
  change(reply);
  return reply;
};
const verified = (extra: Row = {}, code = DELIVERED) => ({ url: GHN_VERIFY, status: 200, trackingNumberSubmitted: code,
  headers: { 'x-ratelimit-remaining': '9' }, body: JSON.stringify({ code: 200, code_message: null, data: { captcha_pass: PASS, expires_in: 600 } }),
  error: null, truncated: false, base64Encoded: false, ...extra });
const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });

function harness({ rows = [verified()] as unknown[], reason = 'ghn-pass', code = DELIVERED, page = {},
  lookup = () => json(fixture('delivered')) } = {}) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (String(input) === GHN_LOOKUP) return lookup();
    return json({ url: ghnPageUrl(code), html: '', statusCode: 200, tier: 3, cookies: [], userAgent: BROWSER,
      capturedResponses: rows, timings: [{ tier: 3, reason }], ...page });
  });
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, environment, tracker: new GhnTracker(environment) };
}

describe('GHN parser', () => {
  it('reads a delivery with its failed attempt, the reason it gives and its closing', () => {
    const result = parseGhn(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-03-04T03:45:00Z',
      last_status_text: 'Hoàn tất', last_update: '2026-03-05T10:00:00Z', expected_delivery: null });
    // The repeated arrival is kept once.
    expect(result.events).toHaveLength(13);
    expect(result.events?.[0]).toEqual({ time: '2026-03-05T10:00:00Z', description: 'Hoàn tất', provider_code: 'finish' });
    expect(result.events?.[1]).toMatchObject({ description: 'Giao hàng thành công', provider_code: 'delivered', stage: 'delivered',
      location: 'Bưu cục Mẫu 2, 3 Đường Mẫu, Quận Mẫu, Hà Nội' });
    // A reason holding a phone is left out; another is kept beside the label.
    expect(result.events?.[2]).toMatchObject({ description: 'Đang giao hàng', stage: 'out_for_delivery' });
    expect(result.events?.[3]).toMatchObject({ provider_code: 'delivery_fail_to_storing', stage: 'in_transit' });
    expect(result.events?.[4]).toMatchObject({ description: 'Giao thất bại: Người nhận hẹn lại ngày giao', stage: 'failed_attempt' });
    expect(result.events?.at(-1)).toMatchObject({ time: '2026-03-01T02:00:00Z', provider_code: 'ready_to_pick', stage: 'registered' });
    expect(result.events?.every((event) => !event.local_time && event.stage_source !== 'wording_rule')).toBe(true);
    // The recipient's address has its field, for the recipient alone; the sender's and the staff stay out.
    expect(result.receiver_address).toBe('PRIVATE 4 Đường Mẫu, Hà Nội');
    expect(viewerText(result)).not.toMatch(/PRIVATE/);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE 5|Nhân Viên|9000001|0900/);
  });

  it('reads wall clocks in Vietnam, orders the scans and labels one by its code', () => {
    const result = parseGhn(fixture('in-transit'), MOVING.toLowerCase());
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: '2026-03-11T07:05:00+07:00',
      expected_delivery: '2026-03-13T23:59:59+07:00' });
    expect(result.expected_delivery_from).toBeUndefined();
    expect(result.events?.map((event) => event.provider_code)).toEqual(['transporting', 'picked', 'ready_to_pick']);
    expect(result.events?.[1]).toEqual({ time: '2026-03-10T15:20:00+07:00', local_time: '2026-03-10T15:20:00', time_zone: 'Asia/Ho_Chi_Minh',
      time_zone_basis: 'carrier', description: 'Đã lấy', location: 'Bưu cục Mẫu 1, 1 Đường Mẫu, Phường Mẫu, Quận Mẫu, Hồ Chí Minh',
      provider_code: 'picked', stage: 'accepted', stage_source: 'carrier_map' });
    const window = parseGhn(changed('in-transit', (reply) => {
      reply.data.order_info.leadtime_order = { from_estimate_date: '2026-03-12T17:00:00Z', to_estimate_date: '2026-03-13T16:59:59Z' };
    }), MOVING);
    expect(window).toMatchObject({ expected_delivery: '2026-03-13T16:59:59Z', expected_delivery_from: '2026-03-12T17:00:00Z' });
  });

  it('reads the return as the way back to the sender', () => {
    const rows = [{ status: 'return', status_name: 'Hàng trả', action_at: '2026-03-12 09:00:00', location: {} },
      { status: 'return_fail', status_name: 'Trả hàng thất bại', action_at: '2026-03-13 09:00:00', location: {} },
      { status: 'returned', status_name: 'Trả hàng thành công', action_at: '2026-03-14 10:00:00', location: {} }];
    const read = (count: number) => parseGhn(changed('in-transit', (reply) => { reply.data.tracking_logs.unshift(...rows.slice(0, count)); }), MOVING);
    expect(read(2)).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    const result = read(3);
    expect(result.events!.slice(0, 3).map((event) => [event.stage, event.return_state]))
      .toEqual([['returned', undefined], ['exception', 'under_way'], ['exception', 'under_way']]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(result.delivered_at).toBeUndefined();
  });

  it('stands on the order\'s own status when it has no scan', () => {
    const empty = (status: string, name = '') => changed('in-transit', (reply) => {
      reply.data.tracking_logs = [];
      Object.assign(reply.data.order_info, { status, status_name: name });
    });
    expect(parseGhn(empty('ready_to_pick'), MOVING)).toMatchObject({ status: 'pending', current_stage: 'registered', provider_code: 'ready_to_pick',
      last_status_text: 'Chờ lấy hàng', last_update: null, summary_only: true, events: [], expected_delivery: '2026-03-13T23:59:59+07:00' });
    expect(() => parseGhn(empty(''), MOVING)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('keeps wrong digits, a refused pass, another order and malformed replies apart', () => {
    expect(() => parseGhn(fixture('digits-refused'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' }));
    expect(() => parseGhn(fixture('pass-refused'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseGhn({ code: 400, code_message: 'PHONE_VERIFY_REQUIRED' }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGhn({ code: 400, code_message: 'SOMETHING_ELSE' }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGhn(fixture('delivered'), MOVING)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGhn({ code: 200, data: null }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGhn([], DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const at of ['', '2026-03-01', '01/03/2026 10:00', '1999-03-01T00:00:00Z', 1772330400000]) {
      expect(() => parseGhn(changed('delivered', (reply) => { reply.data.tracking_logs[0]!.action_at = at; }), DELIVERED), String(at))
        .toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes order codes as the page sends them', () => {
    expect(normalizeGhnCode(' gzzz-zzz1 ')).toBe(DELIVERED);
    for (const raw of ['GZZZ', 'GZZZ ZZZ1 GZZZ ZZZ2 GZZZ ZZZ3', 'GZZZ_ZZZ1', 'x'.repeat(65)]) {
      expect(() => normalizeGhnCode(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it.each(statuses.entries)('maps $code $wording', (entry) => {
    const code = 'code' in entry ? entry.code ?? null : null;
    expect(statusMap.stage(code, normalizeStatusWording(entry.wording))).toBe(entry.stage);
  });
});

describe('GHN tracker', () => {
  it('asks for the phone digits before any request', async () => {
    const h = harness();
    for (const phoneDigits of [undefined, '', '123', '12345', '00 42']) {
      await expect(h.tracker.fetch({ number: DELIVERED, phoneDigits })).rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits' });
    }
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it('gets a pass from the browser service without the digits and looks the parcel up with it', async () => {
    const h = harness();
    await expect(h.tracker.fetch({ number: 'gzzz zzz1', phoneDigits: ` ${DIGITS} ` })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(h.fetcher).toHaveBeenCalledTimes(2);
    const [[, browser], [lookup, init]] = h.fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    const asked = JSON.parse(String(browser.body));
    expect(asked).toMatchObject({ url: ghnPageUrl(DELIVERED), skipHttp: true, maxTier: 3, captureResponses: [GHN_VERIFY] });
    const hash = createHash('sha256').update(`${DELIVERED}|${DIGITS}`).digest('hex');
    expect(String(browser.body)).not.toMatch(new RegExp(`${DIGITS}|${hash}`));
    expect(lookup).toBe(GHN_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'captcha-pass': PASS, token: '', 'User-Agent': BROWSER,
      'Content-Type': 'application/json', Origin: 'https://donhang.ghn.vn', Referer: 'https://donhang.ghn.vn/' } });
    expect(JSON.parse(String(init.body))).toEqual({ order_code: DELIVERED, phone_verify: hash });
    await expect(ghnPhoneVerify(DELIVERED, DIGITS)).resolves.toBe(hash);
    expect(adapter(h.environment)).toMatchObject({ id: 'ghn', steps: ['trawl'], recordsSteps: true });
    expect(adapter(h.environment).recognize).toBeUndefined();
  });

  it('presents the host\'s User-Agent when the browser service names none', async () => {
    const h = harness({ page: { userAgent: null } });
    await h.tracker.fetch({ number: DELIVERED, phoneDigits: DIGITS });
    expect((h.fetcher.mock.calls[1]?.[1]?.headers as Record<string, string>)['User-Agent']).toBe(DEFAULT_USER_AGENT);
  });

  it('answers wrong digits as an input to change, and keeps the pass and hash out of every failure', async () => {
    const wrong = harness({ lookup: () => json(fixture('digits-refused'), { status: 400 }) });
    await expect(wrong.tracker.fetch({ number: DELIVERED, phoneDigits: DIGITS }))
      .rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits', reason: 'phone_digits_mismatch' });
    const hash = createHash('sha256').update(`${DELIVERED}|${DIGITS}`).digest('hex');
    for (const lookup of [() => json('oops', { status: 502 }), () => { throw new TypeError('network down'); }]) {
      const error = await harness({ lookup }).tracker.fetch({ number: DELIVERED, phoneDigits: DIGITS }).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ kind: expect.stringMatching(/^(?:indeterminate|transport)$/) });
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toMatch(new RegExp(`${PASS}|${hash}`));
    }
  });

  it('keeps refusals of the pass, rate limits and an unfinished verification apart', async () => {
    const track = (h: ReturnType<typeof harness>) => h.tracker.fetch({ number: DELIVERED, phoneDigits: DIGITS });
    const refused = JSON.stringify({ code: 400, code_message: 'CAPTCHA_VERIFY_FAIL' });
    await expect(track(harness({ rows: [verified({ status: 400, body: refused })] }))).rejects.toMatchObject({ kind: 'challenge', reason: 'verification_refused' });
    await expect(track(harness({ rows: [verified({ status: 403, body: null, error: 'challenge-html' })] }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(harness({ rows: [verified({ status: 429, body: null, headers: { 'retry-after': '30' } })] })))
      .rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(track(harness({ rows: [], reason: 'ghn-verification_unfinished' }))).rejects.toMatchObject({ kind: 'challenge', reason: 'verification_unfinished' });
    await expect(track(harness({ rows: [], reason: 'ghn-page_unverified', page: { statusCode: 403 } }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(track(harness({ rows: [], reason: 'ghn-runtime' }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(harness({ rows: [verified({ body: JSON.stringify({ code: 200, data: {} }) })] }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(harness({ rows: [verified({ truncated: true })] }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(harness({ lookup: () => json(fixture('pass-refused'), { status: 400 }) }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(harness({ lookup: () => new Response('<title>Just a moment...</title>', { status: 403 }) }))).rejects.toMatchObject({ kind: 'challenge' });
    const reset = Math.floor(Date.now() / 1000) + 20;
    await expect(track(harness({ lookup: () => json({ code: 429, message: 'too many' }, { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }) })))
      .rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: expect.any(Number) });
    await expect(track(harness({ lookup: () => new Response(null, { status: 302, headers: { Location: 'https://ghn.vn/' } }) }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('takes only a pass bound to the whole order code on its own page', async () => {
    const track = (h: ReturnType<typeof harness>) => h.tracker.fetch({ number: DELIVERED, phoneDigits: DIGITS });
    await expect(track(harness({ rows: [verified({}, MOVING)] }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(harness({ rows: [verified(), verified(), verified()] }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(harness({ page: { url: ghnPageUrl(MOVING) } }))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('needs the browser service and the budget for both steps', async () => {
    await expect(new GhnTracker({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null }).fetch({ number: DELIVERED, phoneDigits: DIGITS }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness().tracker.fetch({ number: DELIVERED, phoneDigits: DIGITS }, { budgetMs: 12_000 })).rejects.toMatchObject({ kind: 'budget' });
    await expect(harness().tracker.fetch({ number: 'G-', phoneDigits: DIGITS })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
