import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseTumabodaReply } from './parser.js';

// The synthetic reply's code.
const SAMPLE = 'TB-24081';

type Delivery = Record<string, unknown> & { timeline: Record<string, unknown> };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (delivery: Delivery) => void): string => {
  const reply = JSON.parse(raw('found')) as Delivery;
  change(reply);
  return JSON.stringify(reply);
};
const reply = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TumaBoda HTTP adapter', () => {
  it('asks the tracking frame’s lookup for the code, with the hyphen of the form’s example, and reads a delivery on its way', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(raw('found')));
    // The code as the library's normalization hands it over, without its hyphen.
    const result = await carrier(fetcher).track({ number: 'TB24081' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}${SAMPLE}`);
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Picked up', last_update: '2024-08-15T06:35:00Z', expected_delivery: '2024-08-15T07:10:00Z' });
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2024-08-15T06:35:00Z', 'Picked up', 'in_transit'],
      ['2024-08-15T06:14:30Z', 'Rider assigned', 'registered'],
      ['2024-08-15T06:12:00Z', 'Order placed', 'registered'],
    ]);
    expect(result).toMatchObject({ courier_name: 'Example', receiver_address: 'Example Recipient, Kilimani' });
    expect(viewerText(result)).not.toMatch(/Example|Kilimani/);
    // The pickup place and the positions stay out.
    expect(JSON.stringify(result)).not.toMatch(/Westlands|-1\.2/);
    // A rider on their way to the sender has no parcel yet.
    const assigned = parseTumabodaReply(changed((delivery) => { delete delivery.timeline.pickedUpAt; delivery.status = 'accepted'; }), SAMPLE);
    expect(assigned).not.toHaveProperty('courier_name');
  });

  it('reads a delivered, an arriving and a cancelled delivery, and keeps a wall clock without an offset as one', () => {
    const delivered = parseTumabodaReply(changed((delivery) => {
      delivery.status = 'delivered';
      delivery.timeline.deliveredAt = '2024-08-15T07:02:00.000Z';
    }), SAMPLE);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      delivered_at: '2024-08-15T07:02:00Z', expected_delivery: null });
    expect(delivered.events![0]).toMatchObject({ description: 'Delivered', stage: 'delivered' });
    expect(parseTumabodaReply(changed((delivery) => { delivery.status = 'arrived_at_dropoff'; }), SAMPLE))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Arriving' });
    const cancelled = parseTumabodaReply(changed((delivery) => { delivery.status = 'cancelled'; delivery.cancellationReason = 'Example'; }), SAMPLE);
    expect(cancelled).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Cancelled', expected_delivery: null });
    expect(cancelled).not.toHaveProperty('courier_name');
    expect(delivered.courier_name).toBe('Example');
    // A status the map does not know gives way to the newest staged step.
    expect(parseTumabodaReply(changed((delivery) => { delivery.status = 'example'; }), SAMPLE)).toMatchObject({ current_stage: 'in_transit' });
    const local = parseTumabodaReply(changed((delivery) => {
      for (const [field, value] of Object.entries(delivery.timeline)) if (value) delivery.timeline[field] = String(value).replace('T', ' ').slice(0, 19);
    }), SAMPLE);
    expect(local).toMatchObject({ last_update: null, last_update_local: '2024-08-15T06:35:00' });
    expect(local.events![0]).not.toHaveProperty('time');
    // A reply without the code is read for the code asked; with another code, it says nothing of this one.
    expect(parseTumabodaReply(changed((delivery) => { delete delivery.trackingCode; }), SAMPLE).events).toHaveLength(3);
    expect(() => parseTumabodaReply(raw('found'), 'TB-24082')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads only the tracker’s not-found answer as not found, and anything else as unavailable, a challenge or unreadable', async () => {
    const track = (response: Response, number = SAMPLE) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });
    await expect(track(reply(raw('not-found'), 404))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(raw('not-found'), 404))).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(track(reply('', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('{"error":"Route missing"}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html>Not Found</html>', 404))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(track(reply('', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('', 302))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('<html></html>'))).rejects.toMatchObject({ kind: 'schema' });
    expect(() => parseTumabodaReply('{}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTumabodaReply(changed((delivery) => { delivery.timeline.createdAt = '15/08/2024 09:12'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const undated = changed((delivery) => { delivery.timeline = {}; });
    expect(() => parseTumabodaReply(undated, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'TB/1' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEFG' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
