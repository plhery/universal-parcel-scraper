import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, lookupUrl } from './adapter.js';
import { normalizeAbujaErrandsNumber, parseAbujaErrandsReply } from './parser.js';

// The synthetic replies' numbers.
const DELIVERED = 'AE-NG-TEST0001';
const MOVING = 'AE-NG-TEST0002';

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const reply = (name: string) => JSON.parse(raw(name)) as { data: Record<string, unknown> & { status_timeline: Record<string, unknown>[] } };
const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = (response: Response, number = DELIVERED) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });

describe('AbujaErrands HTTP adapter', () => {
  it('asks the lookup the home page asks, with the hyphens put back, and reads the status changes newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(raw('delivered')));
    const result = await carrier(fetcher).track({ number: 'aengtest0001' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl(DELIVERED));
    expect(String(url)).toBe('https://abujaerrands.com/api/v1/tracking/AE-NG-TEST0001');
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'delivered',
      last_status_text: 'Delivered', last_update: '2026-03-14T13:41:09Z', delivered_at: '2026-03-14T13:41:09Z', expected_delivery: null });
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-03-14T13:41:09Z', 'Delivered', 'delivered'],
      ['2026-03-14T12:05:30Z', 'Out For Delivery', 'out_for_delivery'],
      ['2026-03-14T10:22:00Z', 'Picked Up', 'accepted'],
      ['2026-03-14T09:58:12Z', 'Rider Accepted', 'registered'],
      ['2026-03-14T09:12:47Z', 'Pending', 'registered'],
    ]);
    // Dispatchers' remarks, which can name people and telephones, are left out.
    expect(JSON.stringify(result)).not.toMatch(/Test Recipient|Test Sender|0800/);
  });

  it('keeps a time without a zone as a wall clock and gives an estimate before delivery', async () => {
    const result = await track(json(raw('in-transit')), MOVING);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null,
      last_update_local: '2026-03-15T14:45:00', expected_delivery: '2026-03-16T17:00:00Z' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.map((event) => [event.local_time, event.provider_code])).toEqual([
      ['2026-03-15T14:45:00', 'in_transit'], ['2026-03-15T11:02:00', 'picked_up'], ['2026-03-15T08:30:00', 'pending'],
    ]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('reads the town a parcel goes to, for the owner alone, and not the one it was picked up in', () => {
    const changed = reply('delivered');
    changed.data.pickup_location = { city: 'Sampleville', state: 'FCT' };
    changed.data.delivery_destination = { city: 'Exampleton', state: 'FCT' };
    const result = parseAbujaErrandsReply(changed, DELIVERED);
    expect(result.receiver_address).toBe('Exampleton, FCT');
    expect(viewerText(result)).not.toContain('Exampleton');
    expect(JSON.stringify(result)).not.toContain('Sampleville');
    // A town and a state of one name are said once, and an empty destination says nothing.
    expect(parseAbujaErrandsReply(reply('in-transit'), MOVING).receiver_address).toBe('Kaduna');
    for (const none of [null, {}, { city: null, state: ' ' }]) {
      changed.data.delivery_destination = none;
      expect(parseAbujaErrandsReply(changed, DELIVERED)).not.toHaveProperty('receiver_address');
    }
  });

  it('reads the tracker’s own 404 message, and only it, as not found', async () => {
    await expect(track(json(raw('not-found'), 404))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track(json('{"message":"Not Found"}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(new Response('<html>Not Found</html>', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    // The same message beside a shipment is not an absence.
    expect(() => parseAbujaErrandsReply({ message: 'Tracking number not found.', data: null }, DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps rate limits, verification pages and malformed replies apart from not found', async () => {
    await expect(track(json('{"message":"Too Many Attempts."}', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(new Response('<title>Just a moment...</title>', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(new Response('<html><title>Just a moment...</title></html>', { status: 200 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(new Response('<html>maintenance</html>', { status: 200 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(json('{}', 503))).rejects.toMatchObject({ kind: 'transport' });
    const broken = reply('delivered');
    broken.data.status_timeline[0]!.changed_at = '2026-02-30 10:00:00';
    await expect(track(json(JSON.stringify(broken)))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects a shipment under another number', async () => {
    const other = reply('delivered');
    other.data.tracking_number = 'AE-NG-TEST0009';
    await expect(track(json(JSON.stringify(other)))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('leaves a status it does not know without a stage', () => {
    const changed = reply('in-transit');
    changed.data.delivery_status = 'awaiting_dispatch';
    const result = parseAbujaErrandsReply(changed, MOVING);
    expect(result).toMatchObject({ status: 'unknown', provider_code: 'awaiting_dispatch', last_status_text: 'Awaiting Dispatch' });
    expect(result).not.toHaveProperty('current_stage');
  });

  it('accepts only AE-NG- numbers with eight letters or digits', () => {
    expect(normalizeAbujaErrandsNumber(' ae-ng-test0001 ')).toBe(DELIVERED);
    for (const number of ['AE-NG-TEST001', 'AE-GH-TEST0001', 'TEST00010000', '']) {
      expect(() => normalizeAbujaErrandsNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
