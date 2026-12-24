import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';
import { parseParcelgridReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'DEMO#40217';

type Parcel = Record<string, unknown> & { journey: Record<string, unknown>[]; milestones: Record<string, unknown>; order: Record<string, unknown> };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (parcel: Parcel) => void): string => {
  const reply = JSON.parse(raw('found')) as { data: Parcel };
  change(reply.data);
  return JSON.stringify(reply);
};
const reply = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ParcelGrid HTTP adapter', () => {
  it('asks the tracking page’s lookup for the number and reads the journey of a collected parcel', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(raw('found')));
    const result = await carrier(fetcher).track({ number: ' demo 40217 ' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}DEMO%2340217`);
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2024-03-06T15:45:00+03:00', delivered_at: '2024-03-06T15:45:00+03:00',
      pickup_point: 'Example Station\nExample Town', receiver_name: 'Wanjiru Example' });
    expect(result.events!.map((event) => [event.time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2024-03-06T15:45:00+03:00', 'Delivered', null, 'delivered'],
      ['2024-03-05T11:30:00+03:00', 'Ready for collection', null, 'ready_for_pickup'],
      ['2024-03-04T22:05:00+03:00', 'In transit to destination', 'Example Hub', 'in_transit'],
      ['2024-03-04T17:40:00+03:00', 'Received by Escrow (drop-off)', 'Example Hub', 'accepted'],
      ['2024-03-04T09:16:10+03:00', 'Awaiting handover', null, 'registered'],
      ['2024-03-04T09:15:00+03:00', 'Booking created (pending payment)', 'Example Shop', 'registered'],
    ]);
    expect(viewerText(result)).not.toContain('Wanjiru');
    // The staff who scanned the parcel and the station's phone stay out.
    expect(JSON.stringify(result)).not.toMatch(/Staff|0700000000/);
    expect(parseParcelgridReply(changed((parcel) => { parcel.order.customerName = ''; }), SAMPLE)).not.toHaveProperty('receiver_name');
  });

  it('reads a parcel on its way, a status of its own and the main steps’ times when the journey is empty', () => {
    const moving = changed((parcel) => {
      parcel.currentStatus = { code: 'in_transit', label: 'In transit to destination' };
      parcel.journey = parcel.journey.slice(0, 4);
    });
    expect(parseParcelgridReply(moving, SAMPLE)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'In transit to destination', last_update: '2024-03-04T22:05:00+03:00' });
    expect(parseParcelgridReply(moving, SAMPLE)).not.toHaveProperty('delivered_at');
    // A code the map does not know is staged by its label, or gives way to the newest staged step.
    const returned = changed((parcel) => { parcel.currentStatus = { code: 'return_initiated', label: 'Returned to sender' }; });
    expect(parseParcelgridReply(returned, SAMPLE)).toMatchObject({ current_stage: 'returned', last_status_text: 'Returned to sender' });
    const other = changed((parcel) => { parcel.currentStatus = { code: 'example', label: 'Example status' }; });
    expect(parseParcelgridReply(other, SAMPLE)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Example status' });
    const bare = changed((parcel) => { parcel.journey = []; });
    expect(parseParcelgridReply(bare, SAMPLE).events!.map((event) => [event.description, event.stage])).toEqual([
      ['Delivered', 'delivered'], ['Ready for collection', 'ready_for_pickup'], ['In transit to destination', 'in_transit'],
      ['Received by Escrow (drop-off)', 'accepted'], ['Booking created (pending payment)', 'registered'],
    ]);
    // The number without its `#` is the same number.
    expect(parseParcelgridReply(raw('found'), 'DEMO40217').events).toHaveLength(6);
  });

  it('reads only the tracker’s not-found code as not found, and anything else as invalid, unavailable, a challenge or unreadable', async () => {
    const track = (response: Response, number = SAMPLE) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });
    await expect(track(reply(raw('not-found'), 404))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(raw('not-found'), 404))).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(track(reply(raw('not-found')))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track(reply('{"success":false,"error":"INVALID_TRACKING","message":"Valid tracking number is required"}', 400)))
      .rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(track(reply('{"success":false,"error":{"code":"ROUTE"}}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<!doctype html><html></html>', 404))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('<!doctype html><html></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(track(reply('', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('', 302))).rejects.toMatchObject({ kind: 'transport' });
    expect(() => parseParcelgridReply('{"success":true,"data":{}}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseParcelgridReply(changed((parcel) => { parcel.journey[0]!.timestamp = '04/03/2024 09:15'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // A parcel under another number says nothing of this one.
    expect(() => parseParcelgridReply(raw('found'), 'DEMO#40218')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const undated = changed((parcel) => {
      parcel.journey = [];
      parcel.milestones = {};
    });
    expect(() => parseParcelgridReply(undated, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'DEMO#123' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: '40217' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
