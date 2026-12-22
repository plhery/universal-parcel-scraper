import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { adapter, SELLER_ENDPOINT, SITE_ENDPOINT, SITE_PAGE, XpressbeesTracker } from './adapter.js';
import { parseXpressbees, parseXpressbeesSite } from './parser.js';
const NUMBER = '10009999999980';
const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const fixture = () => read('returned');
const DELIVERED = '153702660789506';
const RETURNING = '94391823031857';
const RETURNED = '14344968962622';
const UNKNOWN = '10009999999980';
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const unknownReply = (number = UNKNOWN) => ({ ...read('site-not-found'), trackingId: number });

describe('Xpressbees tracking page parser', () => {
  it('reads a delivery with its scans on India\'s clock', () => {
    const result = parseXpressbeesSite(read('site-delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-08-26T16:57:00+05:30',
      last_update: '2026-08-26T16:57:00+05:30', timezone: 'Asia/Kolkata' });
    expect(result.events!.map(row => row.stage)).toEqual(['delivered', 'out_for_delivery', 'failed_attempt', 'out_for_delivery',
      'failed_attempt', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted', 'registered']);
    // A hub named after its town is named once.
    expect(result.events![0]!.location).toBe('Rudrapur');
    expect(result.events!.at(-1)!.location).toBe('PCK/FBD - Delhi NCR');
    expect(result).not.toHaveProperty('expected_delivery');
  });
  it('reads the way back to the sender as the return, not as the parcel coming', () => {
    const back = parseXpressbeesSite(read('site-returning'), RETURNING);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return to Origin' });
    // The promised day was the delivery's.
    expect(back).not.toHaveProperty('expected_delivery');
    const returned = parseXpressbeesSite(read('site-returned'), RETURNED);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(returned.events!.slice(0, 4).map(row => [row.stage, row.provider_leg])).toEqual([
      ['returned', 'return'], ['exception', 'return'], ['failed_attempt', 'return'], ['exception', 'return']]);
    expect(returned.delivered_at).toBeUndefined();
  });
  it('keeps the promised day while the parcel is on its way', () => {
    const value = read('site-returning');
    value.data = value.data.slice(2);
    expect(parseXpressbeesSite(value, RETURNING)).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-05-19' });
    value.data = value.data.slice(-4);
    expect(parseXpressbeesSite(value, RETURNING)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parseXpressbeesSite({ ...value, EDD: 'soon' }, RETURNING)).not.toHaveProperty('expected_delivery');
  });
  it('leaves an unknown label without a stage and reads "(HD) Out for Delivery" as the round', () => {
    const value = read('site-delivered');
    value.data = [{ ...value.data[1], label: '(HD) Out for Delivery' }];
    expect(parseXpressbeesSite(value, DELIVERED).current_stage).toBe('out_for_delivery');
    value.data[0].label = 'A new label';
    expect(parseXpressbeesSite(value, DELIVERED)).toMatchObject({ status: 'unknown', last_status_text: 'A new label' });
  });
  it('reads a reply without scans as not found, and refuses another waybill or a changed scan', () => {
    expect(() => parseXpressbeesSite(unknownReply(), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXpressbeesSite(read('site-delivered'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const row = read('site-delivered').data[0];
    for (const data of [[null], [{ ...row, label: '' }], [{ ...row, shipmentDate: '26/08/2026' }], {}, Array(1001).fill(row)]) {
      expect(() => parseXpressbeesSite({ ...read('site-delivered'), data }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Xpressbees seller parser', () => {
  it('uses the newest actual scan rather than the stale return summary', () => {
    const result = parseXpressbees(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update: '2026-01-03T16:00:00Z' });
    expect(result.events?.map(row => row.stage)).toEqual(['returned', 'exception', 'in_transit']);
    expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ provider_leg: 'return', provider_code: 'RTD' });
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-ORDER');
  });
  it('distinguishes an unfinished return leg from completed delivery', () => {
    const value = fixture(); value.data.tracking.shift();
    expect(parseXpressbees(value, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    value.data.tracking[0].status = 'Delivered'; value.data.tracking[0].ship_status = 'delivered';
    expect(parseXpressbees(value, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-03T07:00:00Z' });
  });
  it('retains terminal return categories when wording only says Delivered', () => {
    const value = fixture(); value.data.tracking[0].status = 'Delivered';
    const result = parseXpressbees(value, NUMBER);
    expect(result.current_stage).toBe('returned'); expect(result.delivered_at).toBeUndefined();
  });
  it('refines broad return categories with exact scan wording', () => {
    const value = fixture(); value.data.tracking.shift();
    value.data.tracking[0].ship_status = 'rto in transit';
    expect(parseXpressbees(value, NUMBER).current_stage).toBe('exception');
    value.data.tracking[0].status = 'Return Undelivered';
    expect(parseXpressbees(value, NUMBER).current_stage).toBe('failed_attempt');
    value.data.tracking[0].status = 'Reached at Origin';
    expect(parseXpressbees(value, NUMBER).current_stage).toBe('exception');
  });
  it('rejects mismatched summary or history and other courier attribution', () => {
    const wrong = fixture(); wrong.data.shipment.awb_number = '10000000000002';
    expect(() => parseXpressbees(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const mixed = fixture(); mixed.data.tracking[0].awb_number = '10000000000002';
    expect(() => parseXpressbees(mixed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const other = fixture(); other.data.courier_info.display_name = 'Another courier';
    expect(() => parseXpressbees(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('keeps seller absence inconclusive and unknown events unmapped', () => {
    expect(() => parseXpressbees({ status: false, code: 203, message: 'Invalid AWB' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const value = fixture(); value.data.tracking = [];
    expect(() => parseXpressbees(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    value.data.tracking = [{ awb_number: NUMBER, status: 'New event', ship_status: 'future-code', event_time: 1767456000000 }];
    const result = parseXpressbees(value, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_update: null, events: [{ provider_time_text: '1767456000000' }] });
    expect(result.current_stage).toBeUndefined();
  });
  it('rejects malformed scans and bounds history', () => {
    for (const row of [null, {}, { awb_number: NUMBER, status: {} }]) {
      const value = fixture(); value.data.tracking[0] = row;
      expect(() => parseXpressbees(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const value = fixture(); value.data.tracking.push(value.data.tracking[0]);
    expect(parseXpressbees(value, NUMBER).events).toHaveLength(3);
    value.data.tracking = Array.from({ length: 1001 }, () => value.data.tracking[0]);
    expect(() => parseXpressbees(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});
describe('Xpressbees retrieval', () => {
  it('asks the tracking page alone, with its address as referrer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(read('site-delivered')));
    await expect(new XpressbeesTracker({ fetcher, userAgent: 'Synthetic tracker' }).fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`${SITE_ENDPOINT}/${DELIVERED}`);
    const headers = new Headers(init?.headers);
    expect([headers.get('Referer'), headers.get('User-Agent')]).toEqual([SITE_PAGE, 'Synthetic tracker']);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
  it('asks the seller feed when the page fails, and keeps the page\'s failure for a waybill the feed lacks', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ message: 'Something went wrong!!!', err: {} }, 500)).mockResolvedValueOnce(reply(fixture()));
    await expect(new XpressbeesTracker({ fetcher }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'returned' });
    const [url, init] = fetcher.mock.calls[1]!;
    expect(url).toBe(SELLER_ENDPOINT);
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ AWBNO: NUMBER }), cache: 'no-store', redirect: 'error' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('Blocked', 403)).mockResolvedValueOnce(reply({ status: false, message: 'Invalid Awb no' }));
    await expect(new XpressbeesTracker({ fetcher: blocked }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });
  it('tries the page once more after a network failure', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(read('site-delivered')));
    await expect(new XpressbeesTracker({ fetcher }).fetch(DELIVERED)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('does not ask the seller feed about a waybill the page does not know, or for recognition', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(unknownReply()));
    await expect(new XpressbeesTracker({ fetcher }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const carrier = adapter({ fetcher } as unknown as Parameters<typeof adapter>[0]);
    await expect(carrier.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply({}, 500));
    await expect(adapter({ fetcher: failing } as unknown as Parameters<typeof adapter>[0]).recognize!(UNKNOWN)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(failing).toHaveBeenCalledTimes(1);
  });
  it('does no I/O for invalid or aborted input', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new XpressbeesTracker({ fetcher }).fetch('123')).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(new XpressbeesTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([[404, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s separate from a missing waybill', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('Unavailable', { status: Number(status) }));
    await expect(new XpressbeesTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
  });
});
