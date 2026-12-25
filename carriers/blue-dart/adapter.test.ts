import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { BlueDartTracker, adapter } from './adapter.js';
import { parseBlueDart } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { classifyBlueDartStatus } from './status.js';

const NUMBER = '00000000001';
const returning = readFileSync(new URL('./fixtures/returning.html', import.meta.url), 'utf8');
const html = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
describe('Blue Dart direct tracking', () => {
  it('parses only identity-bound actual scans with Kolkata timestamps', () => {
    const result = parseBlueDart(html, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-01-03T14:00:00+05:30', timezone: 'Asia/Kolkata' });
    expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit']);
    expect(result).toMatchObject({ signed_by: 'Private Recipient', receiver_address: 'Example Town' });
    expect(viewerText(result)).not.toMatch(/Private Recipient|Example Town/);
    expect(JSON.stringify(result)).not.toMatch(/private-reference|no information|Example Origin/);
    expect(parseBlueDart(html.replace('<td>Example Town</td>', '<td> - </td>'), NUMBER)).not.toHaveProperty('receiver_address');
    expect(JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities)
      .toEqual(['history', 'eta', 'signed_by', 'receiver_name', 'receiver_address', 'delivered_at']);
  });
  it('maps a pickup run, the pickup and a shipment back with its shipper', () => {
    const value = html
      .replace('<th>Status</th><td>Shipment Delivered</td>', '<th>Status</th><td>Shipment Returned Back To Shipper</td>')
      .replace('<td>Example Facility</td><td>Shipment Delivered</td>', '<td>Example Facility</td><td>Shipment Returned Back To Shipper</td>')
      .replace('Shipment Out For Delivery', 'Shipment Picked Up')
      .replace('Shipment Arrived At Hub', 'Pickup Employee Is Out To P/U Shipment');
    const result = parseBlueDart(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Shipment Returned Back To Shipper' });
    expect(result.events?.map(e => e.stage)).toEqual(['returned', 'accepted', 'registered']);
    expect(result).not.toHaveProperty('delivered_at');
    for (const entry of statuses.entries) expect(classifyBlueDartStatus(entry.wording)?.stage, entry.wording).toBe(entry.stage);
    // The booked pickup comes before Blue Dart has the parcel.
    expect(statusMapAnswer({ carrier: 'blue-dart', providerCode: null, description: 'Pickup Has Been Registered' })).toEqual({ kind: 'mapped', stage: 'registered' });
    // A delay in Blue Dart's network, in either of its wordings.
    expect(statusMapAnswer({ carrier: 'blue-dart', providerCode: null, description: 'Network Delay, Will Impact Delivery' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
  it('reads a refusal at the door, with the code that confirms it, as a missed round', () => {
    const value = html
      .replace('<th>Status</th><td>Shipment Delivered</td>', '<th>Status</th><td>Consignee Refused To Accept</td>')
      .replace('<td>Example Facility</td><td>Shipment Delivered</td>', '<td>Example Facility</td><td>Consignee Refused To Accept</td>')
      .replace('Shipment Out For Delivery', 'Refusal Confirmation Code Verified');
    const result = parseBlueDart(value, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Consignee Refused To Accept' });
    expect(result.events?.map(e => e.stage)).toEqual(['failed_attempt', 'failed_attempt', 'in_transit']);
    expect(result).not.toHaveProperty('delivered_at');
    // The days it then waits at the delivery office are no rounds of their own.
    expect(parseBlueDart(value.replace('<td>Consignee Refused To Accept</td>', '<td>Undelivered Shipment Held At Location</td>'), NUMBER))
      .toMatchObject({ current_stage: 'exception', last_status_text: 'Undelivered Shipment Held At Location' });
  });
  it('takes the newest scan over a summary that repeats an older row, as a network delay before the hub\'s arrival', () => {
    const delayed = (summary: string, newest: string) => html
      .replace('<th>Status</th><td>Shipment Delivered</td>', `<th>Status</th><td>${summary}</td>`)
      .replace('<td>Example Facility</td><td>Shipment Delivered</td><td>03 Jan 2026</td><td>14:00</td>',
        `<td>Example Hub</td><td>${newest}</td><td>03 Jan 2026</td><td>14:00</td>`)
      .replace('<td>Example Facility</td><td>Shipment Out For Delivery</td>', '<td>Example Hub</td><td>Network Delay, Will Impact Delivery</td>');
    const result = parseBlueDart(delayed('Network Delay, Will Impact Delivery', 'Shipment Arrived At Hub'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment Arrived At Hub' });
    expect(result.events?.map(e => e.stage)).toEqual(['in_transit', 'in_transit', 'in_transit']);
    // The summary can cut the row's last word, which the row then gives.
    expect(parseBlueDart(delayed('Network Delay, Will Impact', 'Shipment Arrived At Hub'), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Shipment Arrived At Hub' });
    expect(parseBlueDart(delayed('Network Delay, Will Impact', 'Network Delay, Will Impact Delivery'), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Network Delay, Will Impact Delivery' });
    // The summary stands when it is the newest row's, or when the newest row's wording is unknown.
    expect(parseBlueDart(delayed('Network Delay, Will Impact Delivery', 'Network Delay, Will Impact Delivery'), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Network Delay, Will Impact Delivery' });
    expect(parseBlueDart(delayed('Network Delay, Will Impact Delivery', 'Some New Wording'), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_status_text: 'Network Delay, Will Impact Delivery' });
  });
  it('follows a refused shipment back under its new waybill', () => {
    const result = parseBlueDart(returning, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Shipment Arrived',
      last_update: '2026-12-22T06:29:00+05:30', expected_delivery: null, receiver_address: 'Example Town' });
    expect(result.events?.map(e => [e.stage, e.provider_leg])).toEqual([['exception', 'return'], ['exception', 'return'], ['exception', 'return'],
      ['exception', undefined], ['failed_attempt', undefined], ['failed_attempt', undefined], ['out_for_delivery', undefined], ['in_transit', undefined], ['accepted', undefined]]);
    // Its delivery there is the return done, not the recipient's delivery.
    const home = parseBlueDart(returning.replaceAll('In Transit Await Delivery Information', 'Shipment Delivered')
      .replaceAll('<td>Example Hub</td><td>Shipment Arrived </td>', '<td>Example Origin</td><td>Shipment Delivered </td>'), NUMBER);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(home.events?.[0]).toMatchObject({ stage: 'returned', provider_leg: 'return' });
    expect(home).not.toHaveProperty('delivered_at');
  });
  it('goes on under the new waybill of a shipment sent elsewhere, with its expected day', () => {
    const result = parseBlueDart(returning.replaceAll("Returned To Origin At Shipper'S Request", 'Shipment Redirected On Fresh Awb'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment Arrived', expected_delivery: '2026-12-24',
      receiver_address: 'Example Origin' });
    expect(result.events?.slice(0, 3).map(e => [e.stage, e.provider_leg])).toEqual([['in_transit', undefined], ['in_transit', undefined], ['in_transit', undefined]]);
  });
  it('refuses a second shipment the one asked for does not name', () => {
    expect(() => parseBlueDart(returning.replace('<th>New Waybill No</th>', '<th>Other No</th>'), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBlueDart(returning.replace(`id="SCAN${NUMBER}"`, 'id="other"'), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
  it('rejects wrong and duplicate summaries and treats an empty shell as schema failure', () => {
    for (const value of [html.replace(NUMBER, '00000000002'), html + html, '<html>Unavailable</html>']) {
      expect(() => parseBlueDart(value, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });
  it("asks again past the balancer's empty pages and keeps the member that answered for the next lookup", async () => {
    const empty = () => new Response('');
    const full = () => new Response(html, { headers: { 'Set-Cookie': 'BIGipServerpl_web=member-a; path=/; Httponly; Secure' } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(empty()).mockResolvedValueOnce(full())
      .mockResolvedValueOnce(new Response(html)).mockResolvedValueOnce(empty()).mockResolvedValueOnce(full());
    const tracker = new BlueDartTracker({ fetcher });
    const cookie = (call: number) => new Headers(fetcher.mock.calls[call]?.[1]?.headers).get('Cookie');
    await expect(tracker.fetch(NUMBER, { budgetMs: 5_000 })).resolves.toMatchObject({ status: 'delivered' });
    expect([cookie(0), cookie(1)]).toEqual([null, null]);
    await expect(tracker.fetch(NUMBER, { budgetMs: 5_000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(cookie(2)).toBe('BIGipServerpl_web=member-a');
    // That member empties too: the cookie goes, and the next request is the balancer's choice.
    await expect(tracker.fetch(NUMBER, { budgetMs: 5_000 })).resolves.toMatchObject({ status: 'delivered' });
    expect([cookie(3), cookie(4)]).toEqual(['BIGipServerpl_web=member-a', null]);
  });

  it('asks again when the connection an empty page came on fails, and not otherwise', async () => {
    const reset = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('')).mockImplementationOnce(reset)
      .mockResolvedValueOnce(new Response(html)).mockImplementationOnce(reset);
    const tracker = new BlueDartTracker({ fetcher });
    await expect(tracker.fetch(NUMBER, { budgetMs: 5_000 })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await expect(tracker.fetch(NUMBER, { budgetMs: 5_000 })).rejects.toMatchObject({ kind: 'transport' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('keeps empty pages to the end of the budget inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(''));
    await expect(new BlueDartTracker({ fetcher }).fetch(NUMBER, { budgetMs: 1_500 }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'Blue Dart returned an empty page' });
    expect(fetcher.mock.calls.length).toBeGreaterThan(1);
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(12);
  });

  it("asks again past a member's 404, and takes 404s alone, a few in a row, as the endpoint gone", async () => {
    const clock = fakeBudgetClock();
    const missing = () => new Response('<html><title></title></html>', { status: 404 });
    const flapping = vi.fn<typeof fetch>().mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response(html));
    await expect(clock.settle(new BlueDartTracker({ fetcher: flapping }).fetch(NUMBER, { budgetMs: 5_000 }))).resolves.toMatchObject({ status: 'delivered' });
    expect(flapping).toHaveBeenCalledTimes(4);
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => missing());
    await expect(clock.settle(new BlueDartTracker({ fetcher: gone }).fetch(NUMBER, { budgetMs: 5_000 }))).rejects.toMatchObject({ kind: 'transport' });
    expect(gone).toHaveBeenCalledTimes(4);
    // Empty and missing pages to the end of the budget stay inconclusive.
    let call = 0;
    const neither = vi.fn<typeof fetch>().mockImplementation(async () => (call++ % 2 ? new Response('') : missing()));
    await expect(clock.settle(new BlueDartTracker({ fetcher: neither }).fetch(NUMBER, { budgetMs: 1_500 })))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'Blue Dart returned empty and missing pages' });
  });

  it('requires the server activation of the no-information panel for a clean negative', () => {
    const reasons = '<div id="reasons" style="display:none"><h4>There is no information on the Waybill/Reference Number/Order Number currently.</h4></div>';
    expect(() => parseBlueDart(reasons, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    for (const script of ['$(function () { $("#reasons").show(); });', "$(function () { $('#reasons').show(); });"]) {
      expect(() => parseBlueDart(`${reasons}<script>${script}</script>`, NUMBER))
        .toThrowError(expect.objectContaining({ kind: 'not_found' }));
    }
    expect(() => parseBlueDart('<script>$("#reasons").show();</script>', NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'schema' }));
  });
  it('does not classify new wording or create an instant from a malformed scan date', () => {
    const value = html.replace('Shipment Arrived At Hub', 'New status').replace('02 Jan 2026', 'invalid date');
    const event = parseBlueDart(value, NUMBER).events?.at(-1);
    expect(event).toMatchObject({ description: 'New status', provider_time_text: 'invalid date 12:00' });
    expect(event).not.toHaveProperty('stage'); expect(event).not.toHaveProperty('time');
  });
  it('preserves the newest unresolved delivery without borrowing an older freshness time', () => {
    const value = html.replace('03 Jan 2026</td><td>14:00', 'date unavailable</td><td>14:00');
    const result = parseBlueDart(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null });
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', provider_time_text: 'date unavailable 14:00' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.map(e => e.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit']);
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(result.events?.[1]?.time).toBe('2026-01-03T08:00:00+05:30');
  });
  it('bounds unresolved date evidence to the scan date cell', () => {
    const date = 'Unresolved '.repeat(10);
    const value = html.replace('03 Jan 2026</td><td>14:00', `${date}</td><td>clock-secret`);
    const event = parseBlueDart(value, NUMBER).events?.[0];
    expect(event?.provider_time_text).toBe(date.trim().slice(0, 64));
    expect(JSON.stringify(event)).not.toMatch(/clock-secret|Private Recipient|private-reference/);
  });
  it('retains an isolated valid clock without creating an instant or freshness date', () => {
    const result = parseBlueDart(html.replace('03 Jan 2026</td><td>14:00', '</td><td>14:00'), NUMBER);
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '14:00' });
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(result.last_update).toBeNull();
    expect(result.delivered_at).toBeUndefined();
  });
  it('rejects contradictory identity fields and incomplete actual scans', () => {
    const duplicate = html.replace('<tr><th>Status</th>', '<tr><th>Waybill No</th><td>00000000002</td></tr><tr><th>Status</th>');
    const incomplete = html.replace('<td>02 Jan 2026</td><td>12:00</td>', '<td>02 Jan 2026</td>');
    for (const value of [duplicate, incomplete]) {
      expect(() => parseBlueDart(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
  it('uses the read-only result endpoint and passes a bounded abort signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(html));
    await new BlueDartTracker({ fetcher }).fetch(NUMBER, { budgetMs: 1000 });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://www.bluedart.com/trackdartresultthirdparty?trackFor=0&trackNo=${NUMBER}`);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('Blue Dart recognition', () => {
  const carrier = (fetcher: typeof fetch) => adapter({ fetcher } as Parameters<typeof adapter>[0]);
  it('recognizes a dated waybill and not one the no-information panel answers', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response(html))).recognize!(NUMBER))
      .resolves.toMatchObject({ known: true });
    const reasons = '<div id="reasons" style="display:none"><h4>There is no information on the Waybill/Reference Number/Order Number currently.</h4></div><script>$("#reasons").show();</script>';
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response(reasons))).recognize!(NUMBER))
      .resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Unavailable</html>'))).recognize!(NUMBER))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(vi.fn<typeof fetch>()).recognize!('A0000000001')).resolves.toEqual({ known: false });
  });
});

describe('Blue Dart numbers', () => {
  it('is asked about eleven digits passing its check only for a lookup in India', () => {
    const number = '12345678903';
    expect(detectCarrierMatch(number).candidates).toContain('blue-dart');
    expect(recognitionAskedCarriers(number, { countryHint: 'IN' })[0]).toBe('blue-dart');
    for (const countryHint of [undefined, 'DE', 'FR', 'CH', 'AE', 'NZ']) {
      expect(recognitionAskedCarriers(number, { countryHint }), `${countryHint}`).not.toContain('blue-dart');
    }
    expect(recognitionAskedCarriers('12345678904', { countryHint: 'IN' })).not.toContain('blue-dart');
  });
});
