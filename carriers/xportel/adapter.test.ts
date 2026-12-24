import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { normalizeXportelNumber, parseXportelReply, XPORTEL_PAGE, xportelLookup, XportelTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'XP20260301001';
const order = (timeline: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ currentStatus: { code: 'BOOKED' }, timeline, ...extra });

describe('Xportel replies', () => {
  it('reads checkpoints and reached milestones newest first, once each, staged by their milestones', () => {
    const result = parseXportelReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ time, description, location, stage, provider_code }) => [time, description, location, stage, provider_code])).toEqual([
      ['2026-03-09T14:32:00-05:00', 'Delivered, In/At Mailbox', 'AUSTIN, TX', 'delivered', 'DELIVERED'],
      ['2026-03-08T14:20:00-05:00', 'Arrived at USPS Regional Facility', 'AUSTIN TX DISTRIBUTION CENTER', 'in_transit', 'IN_TRANSIT'],
      ['2026-03-04T02:00:00Z', 'Departed the origin facility', 'New Delhi', 'in_transit', 'IN_TRANSIT'],
      ['2026-03-02T10:15:00Z', 'Shipment picked up from the seller', 'New Delhi', 'accepted', 'PICKED_UP'],
      ['2026-03-01T06:30:00Z', 'Order Booked', undefined, 'registered', 'BOOKED'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, In/At Mailbox',
      last_update: '2026-03-09T14:32:00-05:00', delivered_at: '2026-03-09T14:32:00-05:00', delivery_carrier: 'usps',
      delivery_tracking_number: '9400111899223197428497' });
    // A last-mile number that is not the named carrier's own is left out.
    expect(parseXportelReply(found.replace('"last_mile": "USPS"', '"last_mile": "Royal Mail"'), NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('reads the country the order goes to, and its town until a checkpoint names it', () => {
    const delivered = parseXportelReply(found, NUMBER);
    expect(delivered).toMatchObject({ destination_country: 'US' });
    expect(delivered).not.toHaveProperty('receiver_address');
    const booked = [{ code: 'BOOKED', displayName: 'Order Booked', timestamp: '2026-03-01T06:30:00', checkpoints: [] }];
    const read = (dropDetails: unknown) => parseXportelReply(order(booked, { dropDetails }), NUMBER);
    const moving = read({ city: 'Inventedville', state: 'ZZ', country: 'United States' });
    expect(moving).toMatchObject({ receiver_address: 'Inventedville, ZZ', destination_country: 'US' });
    expect(viewerText(moving)).not.toContain('Inventedville');
    for (const dropDetails of [undefined, null, {}, { city: '', state: 'ZZ', country: '' }]) {
      const result = read(dropDetails);
      expect(result).not.toHaveProperty('receiver_address');
      expect(result).not.toHaveProperty('destination_country');
    }
  });

  it('reads an order that reached no milestone as listed without history, and other replies as unreadable', () => {
    expect(() => parseXportelReply(order([{ code: 'BOOKED', timestamp: null, checkpoints: [] }, { code: 'LOST', timestamp: '2026-03-01T06:30:00', checkpoints: [] }]), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', order([{ code: '', checkpoints: [] }]), order([{ code: 'BOOKED', checkpoints: {} }]),
      order([{ code: 'IN_TRANSIT', checkpoints: [{ message: 'Departed', timestamp: '04/03/2026 02:00' }] }])]) {
      expect(() => parseXportelReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 letters and digits with a digit', () => {
    expect(normalizeXportelNumber(' xp 20260301001 ')).toBe(NUMBER);
    for (const other of ['XP12', 'XPORTEL', `${NUMBER}/..`, '1'.repeat(31)]) {
      expect(() => normalizeXportelNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Xportel tracker', () => {
  const tracker = (fetcher: typeof fetch) => new XportelTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([xportelLookup(NUMBER), XPORTEL_PAGE]);
    return response();
  });

  it('asks the order by its number, and reads the API\'s error answers', async () => {
    await expect(tracker(site(() => new Response(found))).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(site(() => new Response(missing, { status: 404 }))).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    // As the API answered it before, with HTTP 500 and the message as the error.
    await expect(tracker(site(() => Response.json({ error: 'Order not found' }, { status: 500 }))).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(site(() => Response.json({ error: 'Failed to get tracking information: timeout' }, { status: 500 }))).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    for (const [status, kind] of [[429, 'rate_limited'], [403, 'challenge'], [404, 'transport']] as const) {
      await expect(tracker(site(() => new Response('', { status }))).fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
  });
});
