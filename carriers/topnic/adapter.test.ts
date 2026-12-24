import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeTopnicNumber, parseTopnicReply, topnicLookup, topnicPage, TopnicTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'TN1000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (trackingEvent: unknown) => JSON.stringify({ success: true, trackingEvent });
const row = (deliveryDateTime: unknown, trackingStatus: string, deliveryDescription = '') => ({ deliveryDateTime, trackingStatus, deliveryDescription });

describe('Topnic replies', () => {
  it('reads the shipment’s rows newest first, with their status unless the details name it', () => {
    const result = parseTopnicReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-11T14:20:00Z', 'Delivered to the recipient'],
      ['2026-03-10T08:05:00Z', 'Out for Delivery'],
      ['2026-03-04T22:10:00Z', 'In Transit: Departed from the origin airport'],
      ['2026-03-02T01:30:00Z', 'Order Created: Shipment information received'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered to the recipient',
      last_update: '2026-03-11T14:20:00Z', expected_delivery: null, destination_country: 'GB' });
    // A country the reader does not know keeps its name.
    expect(parseTopnicReply(answer({ shippingToCountryName: 'Atlantis', trackingEventDetails: [row('2026-03-10 08:05', 'Out for delivery')] }), NUMBER))
      .toMatchObject({ destination_country_name: 'Atlantis' });
  });

  it('keeps a clock without an offset as the page shows it, and reads counts of milliseconds as instants', () => {
    const result = parseTopnicReply(answer({ trackingEventDetails: [row('2026-03-10 08:05', 'Out for delivery'),
      row(Date.UTC(2026, 2, 9, 7), 'In transit', 'Arrived at the destination hub')] }), 'AB1234567890');
    expect(result.events!.map(({ time, local_time }) => [time ?? null, local_time ?? null]))
      .toEqual([[null, '2026-03-10T08:05:00'], ['2026-03-09T07:00:00Z', null]]);
    expect(result).toMatchObject({ status: 'out_for_delivery', last_update: null, last_update_local: '2026-03-10T08:05:00' });
  });

  it('reads a null shipment as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseTopnicReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ success: false, errorCode: 409, error: '"trackingNumber" is required' }),
      answer({ topnicTracking: 'TN1000000002', orderId: 'ORD-1', trackingEventDetails: [row('2026-03-02T01:30:00Z', 'Delivered')] })]) {
      expect(() => parseTopnicReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseTopnicReply(answer({ topnicTracking: 'TN1000000002', orderId: NUMBER, trackingEventDetails: [row('2026-03-02T01:30:00Z', 'Delivered')] }),
      NUMBER)).toMatchObject({ status: 'delivered' });
  });

  it('reads a shipment without rows as without history, and other replies as schema errors', () => {
    expect(() => parseTopnicReply(answer({ topnicTracking: NUMBER, trackingEventDetails: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', answer('x'), answer({ trackingEventDetails: {} }), answer({ trackingEventDetails: ['x'] }),
      answer({ trackingEventDetails: [row('soon', 'Delivered')] }), answer({ trackingEventDetails: [row('2026-02-30 10:00', 'Delivered')] })]) {
      expect(() => parseTopnicReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeTopnicNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['TN12', 'TOPNIC', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeTopnicNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Topnic', 'Topnic Logistics', 'Topnic Logistics Limited']) expect(carrierIdFromName(name), name).toBe('topnic');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('topnic');
  });
});

describe('Topnic tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([topnicLookup(NUMBER), topnicPage(NUMBER)]);
      return reply();
    });
    return { fetcher, tracker: new TopnicTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(topnicLookup(NUMBER)).toBe(`https://oms-api.topnic.com.hk/api/delivery/tracking?trackingNumber=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited, failed and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('{"statusCode":500,"message":"Internal server error"}', 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
