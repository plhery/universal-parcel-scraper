import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { ChallengeError, InputRequiredError, NoHistoryError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, BUFFALO_PAGE, buffaloPageUrl, BuffaloTracker } from './adapter.js';
import { normalizeBuffaloNumber, parseBuffaloPage } from './parser.js';
import { buffaloStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DRIVER = fixture('archived-driver.html');
const TWO = fixture('archived-two-orders.html');
const NO_TRACE = fixture('no-trace.html');
const WRONG_CODE = fixture('wrong-code.html');
// Public samples (sources in numbers.json): the driver's page, and the two orders one archived lookup shows.
const DRIVER_NUMBER = 'BUFZA6051394216YQ';
const [FIRST, SECOND] = ['BUFZA6033854919YQ', 'BUFZA6031146119YQ'];
const digits = '1234';
const wrap = (rows: string, order = DRIVER_NUMBER, tips = '') => `<form action="/tracks.html" method="post">${tips}</form>
  <div class="buffalo_tracking_wrapper"><div class="buffalo_tracking_list"><div class="el-collapse"><div class="el-collapse-item">
  <div class="el-collapse-item__header order_list"><div class="buffalo_tracking_item_title"><div class="d_flex">
  <h5 class="order1">Order No:${order}</h5><h5>Custom No:BG-0000000000</h5></div><p class="color_active"></p></div></div>
  <div class="el-collapse-item__wrap order_detail"><div class="el-collapse-item__content"><div class="record_img_area"></div>
  <ul class="el-timeline">${rows}</ul></div></div></div></div></div></div>`;
const row = (time: string, text: string) => `<li class="el-timeline-item"><div class="el-timeline-item__wrapper">
  <div class="el-timeline-item__timestamp is-top">${time}</div><div class="el-timeline-item__content"><div class="el-card is-always-shadow">
  <div class="el-card__body"><p style="font-size: 20px;">${text}</p></div></div></div></div></li>`;

describe('BUFFALO tracker page', () => {
  it("reads an order's rows with the offsets they state, its depots and the driver's round", () => {
    const result = parseBuffaloPage(DRIVER, DRIVER_NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Driver Pick the Order', last_update: '2024-05-21T08:20:00+02:00' });
    expect(result.events).toHaveLength(17);
    expect(result.events?.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(result.events?.find((event) => event.description === 'Receive in [PretoriaDC]')).toMatchObject({ location: 'PretoriaDC', stage: 'in_transit' });
    expect(result.events?.find((event) => event.description?.startsWith('Pack completed'))).toMatchObject({ location: 'JHBDC' });
    expect(result.events?.at(-1)).toMatchObject({ description: 'Order Confirmed', time: '2024-05-16T16:34:00+08:00', stage: 'registered' });
    expect(result.events?.filter((event) => event.stage === 'customs').map((event) => event.description)).toEqual([
      'Tax Paid', 'Customs VAT and duty can be paid now, please pay in time', 'Arrival at South Africa customs']);
    expect(result.events?.find((event) => event.description === 'Clearance finished')).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it('picks the order of the number among several, with the local courier rows after the hand-over', () => {
    const first = parseBuffaloPage(TWO, FIRST);
    const second = parseBuffaloPage(TWO, SECOND);
    expect(first.events?.length).toBeGreaterThan(10);
    expect(second.events?.length).toBeGreaterThan(10);
    expect(first.events).not.toEqual(second.events);
    for (const result of [first, second]) {
      expect(result.events?.every((event) => event.stage_source === 'carrier_map')).toBe(true);
      expect(result.events?.at(-1)?.description).toBe('Order Confirmed');
    }
    const handover = [...first.events!, ...second.events!].filter((event) =>
      ['Transit to thirdparty Express', 'WAYBILL IMPORTED', 'SCANNED INTO DEPOT AT'].includes(event.description!));
    expect(handover.length).toBeGreaterThan(2);
    expect(handover.every((event) => event.stage === 'in_transit')).toBe(true);
    expect(() => parseBuffaloPage(TWO, DRIVER_NUMBER)).toThrow(SchemaError);
  });

  it('leaves the row that corrects the delivery address without a stage, with the reason', () => {
    const row = 'Client Correct the Information：{City: Exampleville}>>{Sampletown};{Suburb: Example}>>{Sample}';
    expect(buffaloStage(row)).toBeNull();
    expect(statusMapAnswer({ carrier: 'buffalo-ex', providerCode: null, description: row })).toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('address') });
  });

  it('names the order number for a custom number the reader gave', () => {
    const custom = normalizeBuffaloNumber('BG-24051550S6KJ1V3R');
    expect(parseBuffaloPage(DRIVER, custom)).toMatchObject({ canonical_tracking_number: DRIVER_NUMBER, last_status_text: 'Driver Pick the Order' });
  });

  it("asks for the digits again when the page finds nothing under them, and reads a refused code as the form's check", () => {
    expect(() => parseBuffaloPage(NO_TRACE, 'BUFZA6000000000YQ')).toThrow(InputRequiredError);
    try { parseBuffaloPage(NO_TRACE, 'BUFZA6000000000YQ'); } catch (error) {
      expect(error).toMatchObject({ field: 'phoneDigits', reason: 'phone_digits_mismatch' });
    }
    expect(() => parseBuffaloPage(WRONG_CODE, 'BUFZA6000000000YQ')).toThrow(ChallengeError);
    const turnstile = '<div class="tracking_tips tracking_turnstile_tip" style="">Security check failed, please try again</div>';
    expect(() => parseBuffaloPage(wrap('', DRIVER_NUMBER, turnstile), DRIVER_NUMBER)).toThrow(ChallengeError);
    const busy = '<div class="tracking_tips tracking_error_tip" style="">Too many requests, please try again later</div>';
    expect(() => parseBuffaloPage(wrap('', DRIVER_NUMBER, busy), DRIVER_NUMBER)).toThrow(RateLimitedError);
    const other = '<div class="tracking_tips tracking_error_tip" style="">Something else</div>';
    expect(() => parseBuffaloPage(wrap('', DRIVER_NUMBER, other), DRIVER_NUMBER)).toThrow(SchemaError);
  });

  it('fails closed on a firewall page, a page without its form, an order without rows and a row it cannot read', () => {
    expect(() => parseBuffaloPage('<html><body>您的请求疑似攻击行为</body></html>', DRIVER_NUMBER)).toThrow(ChallengeError);
    expect(() => parseBuffaloPage('<html><body>Hello</body></html>', DRIVER_NUMBER)).toThrow(SchemaError);
    expect(() => parseBuffaloPage('<form></form><div class="buffalo_tracking_wrapper"></div>', DRIVER_NUMBER)).toThrow(SchemaError);
    expect(() => parseBuffaloPage(wrap(''), DRIVER_NUMBER)).toThrow(NoHistoryError);
    expect(() => parseBuffaloPage(wrap(row('2024-05-21 08:20 Tuesday', 'Dispatching')), DRIVER_NUMBER)).toThrow(SchemaError);
    expect(() => parseBuffaloPage(wrap(row('2024-02-30 08:20(GMT+2) Friday', 'Dispatching')), DRIVER_NUMBER)).toThrow(SchemaError);
    expect(() => parseBuffaloPage(wrap(row('2024-05-21 08:20(GMT+2) Tuesday', '')), DRIVER_NUMBER)).toThrow(SchemaError);
    expect(parseBuffaloPage(wrap(row('2024-05-21 18:05(GMT+2) Tuesday', 'Client Received')), DRIVER_NUMBER))
      .toMatchObject({ status: 'delivered', delivered_at: '2024-05-21T18:05:00+02:00' });
  });

  it("stages every wording statuses.json records, and an unknown one by the shared rules", () => {
    for (const { wording, stage } of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    // The local courier's rows, its depot after "Site:" and its reason after a full-width colon.
    for (const [wording, stage] of [['The parcel has been scanned into depot. Site: ABC', 'in_transit'],
      ['The parcel out bound for delivery. Site: ABC', 'out_for_delivery'],
      ['Delivery failed. Site: ABC, failure reason：COMPANY CLOSED', 'failed_attempt']] as const) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    }
    const result = parseBuffaloPage(wrap(row('2024-05-21 08:20(GMT+2) Tuesday', 'Delivered')), DRIVER_NUMBER);
    expect(result.events?.[0]?.stage_source).toMatch(/^wording:/);
  });
});

function harness(rows: unknown[], { reason = 'buffalo-ex-reply', url = buffaloPageUrl(DRIVER_NUMBER), statusCode = 200 } = {}) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ url, html: '', statusCode,
    tier: 3, cookies: [], capturedResponses: rows, timings: [{ tier: 3, reason }] }), { headers: { 'content-type': 'application/json' } }));
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, tracker: new BuffaloTracker(environment), environment };
}
const reply = (body: string | null, extra: Record<string, unknown> = {}) => ({ url: BUFFALO_PAGE, status: 200, headers: { 'content-type': 'text/html' },
  body, trackingNumberSubmitted: DRIVER_NUMBER, phoneDigitsSubmitted: true, ...extra });

describe('BUFFALO adapter', () => {
  it('asks for the phone digits before any request', async () => {
    const { fetcher, tracker } = harness([]);
    await expect(tracker.fetch({ number: DRIVER_NUMBER })).rejects.toMatchObject({ kind: 'input_required', field: 'phoneDigits' });
    await expect(tracker.fetch({ number: DRIVER_NUMBER, phoneDigits: '12a4' })).rejects.toBeInstanceOf(InputRequiredError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends the digits only in the fragment of the page the browser service opens, and reads the last reply', async () => {
    const { fetcher, environment } = harness([reply(WRONG_CODE), reply(DRIVER)]);
    const result = await adapter(environment).track({ number: DRIVER_NUMBER, phoneDigits: digits });
    expect(result).toMatchObject({ last_status_text: 'Driver Pick the Order' });
    const sent = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(sent).toMatchObject({ url: `${buffaloPageUrl(DRIVER_NUMBER)}#trawl-phone-digits=${digits}`, skipHttp: true, maxTier: 3,
      captureResponses: [BUFFALO_PAGE] });
  });

  it('refuses replies the browser service did not bind to the number and these digits', async () => {
    for (const rows of [[reply(DRIVER, { trackingNumberSubmitted: FIRST })], [reply(DRIVER, { phoneDigitsSubmitted: undefined })],
      Array.from({ length: 5 }, () => reply(DRIVER))]) {
      await expect(harness(rows).tracker.fetch({ number: DRIVER_NUMBER, phoneDigits: digits })).rejects.toBeInstanceOf(SchemaError);
    }
    await expect(harness([reply(DRIVER)], { url: 'https://www.buffaloex.com/index.html' }).tracker.fetch({ number: DRIVER_NUMBER, phoneDigits: digits }))
      .rejects.toBeInstanceOf(SchemaError);
  });

  it("keeps the form's refusals, the firewall and the service's reasons apart", async () => {
    const run = (rows: unknown[], options?: Parameters<typeof harness>[1]) => harness(rows, options).tracker.fetch({ number: DRIVER_NUMBER, phoneDigits: digits });
    await expect(run([reply(NO_TRACE)])).rejects.toMatchObject({ field: 'phoneDigits', reason: 'phone_digits_mismatch' });
    await expect(run([reply(null, { status: 418 })])).rejects.toBeInstanceOf(ChallengeError);
    await expect(run([reply(null, { status: 429, headers: { 'retry-after': '30' } })])).rejects.toBeInstanceOf(RateLimitedError);
    await expect(run([reply(null, { error: 'body-read' })])).rejects.toBeInstanceOf(TransportError);
    await expect(run([], { statusCode: 418 })).rejects.toBeInstanceOf(ChallengeError);
    await expect(run([], { reason: 'buffalo-ex-runtime' })).rejects.toBeInstanceOf(TransportError);
    await expect(run([], { reason: 'buffalo-ex-captcha_unreadable' })).rejects.toMatchObject({ reason: 'captcha_unreadable' });
    await expect(run([], { reason: 'buffalo-ex-verification_unfinished' })).rejects.toMatchObject({ reason: 'verification_unfinished' });
    await expect(new BuffaloTracker({ recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: null })
      .fetch({ number: DRIVER_NUMBER, phoneDigits: digits })).rejects.toBeInstanceOf(ChallengeError);
  });
});
