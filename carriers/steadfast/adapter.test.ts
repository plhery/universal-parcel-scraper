import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { capabilityUrlFromTyped, normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import { parseSteadfastPage, steadfastLink } from './parser.js';

// Synthetic private codes of a text message's link, and the tracking codes the synthetic pages head.
const TOKEN = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z'; // gitleaks:allow
const NUMBER = TOKEN.toUpperCase();
const DASHED = 'Ab3d-Ef6h_Ij9kLm2nOp5qRs8tUv1wXy';
const DELIVERED_CODE = 'SFR260709ST0A1B2C3D4';
const RETURNED_CODE = 'SFR260921ST5E6F7A8B9';
const link = (code = TOKEN, rest = '') => `https://steadfast.com.bd/tl/${code}${rest}`;

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const DELIVERED = fixture('delivered');
const RETURNED = fixture('returned');
const NOT_AVAILABLE = fixture('not-available');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = (fetcher: typeof fetch, number = NUMBER, trackingUrl = link()) => carrier(fetcher).track({ number, trackingUrl }, { budgetMs: 2000 });
const tokenLink = (url = link()) => steadfastLink(url, NUMBER);
const errorOf = async (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error);

describe('Steadfast tracking links', () => {
  it('reads the private code of a text message’s link as the number, and keeps the link', () => {
    expect(parseTrackingInput(link())).toEqual({ trackingNumber: NUMBER, carrier: 'steadfast', confidence: 'high',
      candidates: ['steadfast'], preferred: [], trackingUrl: link(), source: 'link' });
    expect(parseTrackingInput(`Track your parcel: https://steadfast.com.bd/t/${TOKEN}?utm_source=sms`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'steadfast', trackingUrl: `https://steadfast.com.bd/t/${TOKEN}?utm_source=sms` });
    expect(parseTrackingInput(link(DASHED))).toMatchObject({ trackingNumber: DASHED.replace(/[-_]/g, '').toUpperCase(), carrier: 'steadfast' });
    expect(parseTrackingInput(link('AbcdEfghIjklMnopQrstUvwxYzabCdef'))).toMatchObject({ trackingNumber: 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEF', carrier: 'steadfast' });
    // The older links name a tracking code, which stays the number, and a tracking code in a private code's place opens nothing.
    expect(parseTrackingInput('https://steadfast.com.bd/t/6106EBC07')).toMatchObject({ trackingNumber: '6106EBC07', carrier: 'steadfast' });
    expect(parseTrackingInput(link(DELIVERED_CODE))).toMatchObject({ trackingNumber: DELIVERED_CODE });
    expect(normalizeCarrierInputs('steadfast', NUMBER, `https://www.steadfast.com.bd/t/${TOKEN}/?utm_campaign=x`, ''))
      .toEqual({ trackingUrl: link(), postcode: null, phoneDigits: null, houseNumber: null });
  });

  it('takes the link with the number its code stands for, or with a tracking code the page must show', () => {
    expect(tokenLink()).toEqual({ url: link(), number: NUMBER, linkNumber: true });
    expect(steadfastLink(link(DASHED), DASHED.replace(/[-_]/g, ''))).toEqual({ url: link(DASHED), number: DASHED.replace(/[-_]/g, '').toUpperCase(), linkNumber: true });
    expect(steadfastLink(link(), DELIVERED_CODE.toLowerCase())).toEqual({ url: link(), number: DELIVERED_CODE, linkNumber: false });
    expect(steadfastLink(link(), '6106EBC07')).toMatchObject({ linkNumber: false });
    const refused = (url: string, number = NUMBER) => expect(() => steadfastLink(url, number), url).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    refused(link('Zz9' + TOKEN.slice(3)));
    refused(link(), 'SOMEOTHERNUMBER1');
    refused(link(DELIVERED_CODE), DELIVERED_CODE);
    for (const other of [`http://steadfast.com.bd/tl/${TOKEN}`, `https://steadfast.example/tl/${TOKEN}`, `https://app.steadfast.com.bd/tl/${TOKEN}`,
      `https://steadfast.com.bd/track/${TOKEN}`, `${link()}#x`, `${link()}?ref=1`, `https://user@steadfast.com.bd/tl/${TOKEN}`,
      `https://steadfast.com.bd:8443/tl/${TOKEN}`, link('Ab3dEf6hIj9kLm2nOp5'), link(`${TOKEN}/x`), 'not a link']) {
      refused(other);
    }
  });

  it('builds the link from a private code as the reader typed it, keeping the case its page needs', () => {
    expect(capabilityUrlFromTyped('steadfast', ` ${TOKEN} `)).toBe(link());
    expect(capabilityUrlFromTyped('steadfast', DASHED)).toBe(link(DASHED));
    expect(normalizeCarrierInputs('steadfast', NUMBER, capabilityUrlFromTyped('steadfast', TOKEN)!, '')).toMatchObject({ trackingUrl: link() });
    for (const other of [DELIVERED_CODE, '6106EBC07', 'short', `${TOKEN}?x`]) expect(capabilityUrlFromTyped('steadfast', other), other).toBeNull();
  });
});

describe('Steadfast tracking adapter', () => {
  it('opens the link’s page in English, once', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(DELIVERED));
    await expect(track(fetcher)).resolves.toMatchObject({ current_stage: 'delivered', canonical_tracking_number: DELIVERED_CODE });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]! as [string, RequestInit];
    expect(String(url)).toBe(link());
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(new Headers(init.headers).get('accept-language')).toBe('en');
    expect(carrier(fetcher)).toMatchObject({ id: 'steadfast', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('asks for the link before any request, and dates the rows on Dhaka’s clock', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(DELIVERED));
    expect(() => carrier(fetcher).track({ number: DELIVERED_CODE })).toThrow(expect.objectContaining({ kind: 'input_required', field: 'trackingUrl' }));
    expect(fetcher).not.toHaveBeenCalled();
    const pasted = parseTrackingInput(link());
    const answer = await createTracker({ fetcher, env: {}, providers: [] }).track({ number: pasted.trackingNumber, carrier: 'steadfast', trackingUrl: pasted.trackingUrl });
    expect(answer).toMatchObject({ carrier: 'steadfast', source: 'steadfast' });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-07-13T19:46', time_zone: 'Asia/Dhaka' });
    expect(Date.parse(answer.result.events[0]!.time!)).toBe(Date.parse('2026-07-13T13:46:00Z'));
  });

  it('opens a typed tracking code’s link only for the parcel the page heads', async () => {
    await expect(track(vi.fn<typeof fetch>().mockResolvedValue(html(DELIVERED)), DELIVERED_CODE))
      .resolves.not.toHaveProperty('canonical_tracking_number');
    expect(await errorOf(track(vi.fn<typeof fetch>().mockResolvedValue(html(DELIVERED)), RETURNED_CODE)))
      .toMatchObject({ kind: 'input_required', field: 'trackingUrl', reason: 'tracking_url_mismatch' });
  });

  it('reads an unknown or expired link as not found, and keeps challenges, limits and changed pages apart', async () => {
    const answer = (response: () => Response) => errorOf(track(vi.fn<typeof fetch>().mockImplementation(async () => response())));
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(await answer(() => html(NOT_AVAILABLE, { status: 404 }))).toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html(NOT_AVAILABLE))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => html('<h1>Not Found</h1>', { status: 404 }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => html('', { status: 429, headers: { 'Retry-After': '60' } }))).toMatchObject({ kind: 'rate_limited', retryAfterMs: 60_000 });
    expect(await answer(() => html(challenge, { status: 403 }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html(challenge))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('Forbidden', { status: 403 }))).toMatchObject({ kind: 'challenge', reason: 'denied' });
    expect(await answer(() => html('', { status: 503 }))).toMatchObject({ kind: 'maintenance' });
    expect(await answer(() => html('', { status: 302, headers: { Location: 'https://steadfast.com.bd/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => html(NOT_AVAILABLE, { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response('{}', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
  });

  it('sends a read that never reached the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(html(DELIVERED));
    await expect(track(fetcher)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('Steadfast pages', () => {
  it('reads the rows newest first, leaving out the sender’s changes and a rider’s note that quotes a phone', () => {
    expect(parseSteadfastPage(DELIVERED, 200, tokenLink())).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Consignment has been marked as delivered by rider.', last_update: null, last_update_local: '2026-07-13T19:46',
      expected_delivery: null, canonical_tracking_number: DELIVERED_CODE,
      sender_name: 'Example Shop', receiver_name: 'Example Recipient', receiver_address: '1 Example Road, Example Town',
      courier_name: 'Example Rider', courier_phone: '01000000001', weight_kg: 1,
      events: [
        { local_time: '2026-07-13T19:46', description: 'Consignment has been marked as delivered by rider.', stage: 'delivered', stage_source: 'carrier_map' },
        { local_time: '2026-07-13T07:14', description: 'Assigned to rider.', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { local_time: '2026-07-12T18:02', description: 'Removed from Assignlist', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-07-12T17:58', description: 'Rider Note: "Phn ricive kore ni"' },
        { local_time: '2026-07-12T16:30', description: 'Assigned to rider.', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { local_time: '2026-07-12T15:27', location: 'MODINA MARKET (SYLHET)', description: 'Consignment has been received at MODINA MARKET (SYLHET).', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-07-12T10:56', description: 'Consignment sent to MODINA MARKET (SYLHET). Dispatch ID: 15512966', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-07-12T01:32', description: 'Lot ID: 1 has been removed from dispatch list. Dispatch ID: 15503533' },
        { local_time: '2026-07-10T09:06', location: 'SAVAR WAREHOUSE', description: 'Consignment has been received at SAVAR WAREHOUSE. By Sorter No: 3.', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-07-09T22:15', description: 'Consignment sent to SAVAR WAREHOUSE. Dispatch ID: 15443897', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-07-09T20:33', description: 'Consignment status has been updated as Pending', stage: 'registered', stage_source: 'carrier_map' },
        { local_time: '2026-07-09T19:00', description: 'Consignment created by Sender(API).', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
  });

  it('never reads the recipient’s phone, the invoice or the cash to collect, and names the rider only for the recipient’s round', () => {
    const [delivered, returned] = [parseSteadfastPage(DELIVERED, 200, tokenLink()), parseSteadfastPage(RETURNED, 200, tokenLink())];
    const answer = JSON.stringify([delivered, returned]);
    for (const dropped of ['01000000000', '01000000002', 'Address', 'COD', '1,000', 'Invoice', 'EXAMPLE-0001', 'Changes', 'call', '2 Example Road']) expect(answer).not.toContain(dropped);
    for (const result of [delivered, returned]) expect(viewerText(result)).not.toMatch(/Example (?:Recipient|Road|Rider)|0100000000/);
    expect(returned).toMatchObject({ sender_name: 'Example Shop', receiver_name: 'Example Recipient' });
    for (const field of ['courier_name', 'courier_phone']) expect(returned).not.toHaveProperty(field);
  });

  it('reads a parcel listed to go back as returned, over the sender’s requests that move nothing', () => {
    const answer = parseSteadfastPage(RETURNED, 200, tokenLink());
    expect(answer).toMatchObject({ status: 'exception', current_stage: 'returned', canonical_tracking_number: RETURNED_CODE, last_update_local: '2026-10-02T14:11' });
    expect(answer.events?.map((event) => event.stage ?? null)).toEqual(['returned', 'in_transit', null, null, 'out_for_delivery', 'in_transit', 'registered']);
    const notice = parseSteadfastPage(RETURNED.replace(/<li class="sf-timeline__item is-current">[\s\S]*?<\/li>/, ''), 200, tokenLink());
    expect(notice).toMatchObject({ current_stage: 'in_transit', last_status_text: expect.stringContaining('BOGURA') });
    // A cancellation request newest leaves the stage of the row before it.
    const requested = RETURNED.replace(/<li class="sf-timeline__item is-current">[\s\S]*?<\/li>/, '').replace(/<li class="sf-timeline__item ">[\s\S]*?<\/li>/, '');
    expect(parseSteadfastPage(requested, 200, tokenLink())).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Sender requested to resend.' });
  });

  it('reads the badge of a page without rows', () => {
    const empty = DELIVERED.replace(/<ol class="sf-timeline">[\s\S]*?<\/ol>/, '<ol class="sf-timeline"></ol>');
    expect(parseSteadfastPage(empty, 200, tokenLink())).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', summary_only: true, events: [] });
    expect(parseSteadfastPage(empty.replace('</span>Delivered</span>', '</span>In review</span>'), 200, tokenLink()))
      .toMatchObject({ status: 'unknown', last_status_text: 'In review', summary_only: true });
  });

  it('reads a clock only in the form the page writes it, and refuses a changed page', () => {
    const at = (time: string) => DELIVERED.replace('Jul 13, 2026 07:46 pm', time);
    expect(parseSteadfastPage(at('Jan 01, 2026 12:05 am'), 200, tokenLink()).events?.[0]).toMatchObject({ local_time: '2026-01-01T00:05' });
    expect(parseSteadfastPage(at('Dec 31, 2026 12:59 PM'), 200, tokenLink()).events?.[0]).toMatchObject({ local_time: '2026-12-31T12:59' });
    for (const time of ['Feb 30, 2026 07:46 pm', 'Jul 13, 2026 13:46 pm', 'Jul 13, 2026 00:46 am', 'Jul 13 2026 07:46 pm', '2026-07-13 19:46', 'Jul 13, 2026', '']) {
      expect(() => parseSteadfastPage(at(time), 200, tokenLink()), time).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const changed of [DELIVERED.replaceAll(DELIVERED_CODE, 'ORDER-1'), DELIVERED.replace('sf-timeline__time', 'sf-timeline__when'),
      DELIVERED.replace(/<span class="sf-badge [^"]*"><span[^>]*><\/span>Delivered<\/span>/, ''), '<html><body><main></main></body></html>',
      DELIVERED.replace('<ol class="sf-timeline">', `<ol class="sf-timeline">${'<li class="sf-timeline__item"><p class="sf-timeline__text">x</p><time class="sf-timeline__time">Jul 13, 2026 07:46 pm</time></li>'.repeat(301)}`)]) {
      expect(() => parseSteadfastPage(changed, 200, tokenLink())).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages the wordings by Steadfast’s map, and leaves its notices to the rows around them', () => {
    const answer = (wording: string, code: string | null = null) => statusMapAnswer({ carrier: 'steadfast', providerCode: code, description: wording });
    expect(answer('Consignment sent to RANGPUR HUB.  Dispatch ID: 14214285')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Consignment has been received at RANGPUR HUB.')).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(answer('Rider Note: "Customer will take it tomorrow"')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('Delivered', 'badge-delivered')).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(answer('Consignment has been sent somewhere')).toMatchObject({ kind: 'unknown' });
  });
});
