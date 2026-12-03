import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeShipwaysNumber, parseShipwaysReply, shipwaysLookup, shipwaysPage, ShipwaysTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const ORDER = 'ORD-20260301-17';

describe('ShipWays replies', () => {
  it('reads the scans newest first, once each, staged by their wording or stage label', () => {
    const result = parseShipwaysReply(found, ` ${ORDER} `);
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location, stage])).toEqual([
      ['2026-03-09T13:32:00Z', 'Delivered', 'London, GB', 'delivered'],
      ['2026-03-09T07:05:00Z', 'Out for delivery', 'London, GB', 'out_for_delivery'],
      ['2026-03-07T09:40:00Z', 'Arrived at the destination facility', 'London, GB', 'in_transit'],
      ['2026-03-04T02:00:00Z', 'Departed the origin facility', 'New Delhi, IN', 'in_transit'],
      ['2026-03-02T10:15:00Z', 'Picked up from the seller', 'New Delhi, IN', expect.any(String)],
      // Wording the shared rules do not know stays unstaged.
      ['2026-03-01T06:30:00Z', 'Shipment booked', undefined, undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: '2026-03-09T13:32:00Z',
      delivered_at: '2026-03-09T13:32:00Z', expected_delivery: null, service_name: 'ShipWays Express', canonical_tracking_number: 'SW2603010001' });
    // Asked by its own number, the shipment names no other.
    expect(parseShipwaysReply(found, 'SW2603010001')).not.toHaveProperty('canonical_tracking_number');
    // A date without an offset is a wall clock.
    const wall = parseShipwaysReply(JSON.stringify({ events: [{ status: 'Delivered', date: '2026-03-09 19:02' }] }), ORDER);
    expect(wall.events).toEqual([{ local_time: '2026-03-09T19:02:00', description: 'Delivered', stage: 'delivered', stage_source: expect.any(String) }]);
  });

  it('reads a shipment without scans as listed without history, and other replies as unreadable', () => {
    expect(() => parseShipwaysReply(JSON.stringify({ trackingNumber: 'SW2603010001', events: [] }), ORDER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ events: {} }), JSON.stringify({ events: [{ status: 'Delivered', date: '09/03/2026' }] })]) {
      expect(() => parseShipwaysReply(body, ORDER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 4 to 60 letters, digits, dashes and underscores with a digit', () => {
    expect(normalizeShipwaysNumber(` ${ORDER} `)).toBe(ORDER);
    for (const other of ['A1', 'SHIPWAYS', 'SW 2603', `${ORDER}/..`, '1'.repeat(61)]) {
      expect(() => normalizeShipwaysNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('ShipWays tracker', () => {
  const tracker = (fetcher: typeof fetch) => new ShipwaysTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([shipwaysLookup(ORDER), shipwaysPage(ORDER)]);
    return response();
  });

  it('asks the number on the page\'s API, and reads its not-found answer', async () => {
    await expect(tracker(site(() => new Response(found))).fetch(ORDER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(site(() => new Response(missing, { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8' } }))).fetch(ORDER))
      .rejects.toMatchObject({ kind: 'not_found' });
    for (const [response, kind] of [[new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }), 'transport'],
      [new Response('', { status: 429 }), 'rate_limited'], [new Response('', { status: 403 }), 'challenge']] as const) {
      await expect(tracker(site(() => response)).fetch(ORDER)).rejects.toMatchObject({ kind });
    }
  });
});
