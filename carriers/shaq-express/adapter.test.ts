import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseShaqReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'SQX240815';

type Parcel = Record<string, unknown> & { trackingHistory: Record<string, unknown>[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (parcel: Parcel) => void): string => {
  const reply = JSON.parse(raw('found')) as { data: Parcel };
  change(reply.data);
  return JSON.stringify(reply);
};
const reply = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ShaQ Express HTTP adapter', () => {
  it('asks the package page’s lookup for the number and reads the dated steps of a package on its way', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(raw('found')));
    const result = await carrier(fetcher).track({ number: ' sqx-240 815 ' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}${SAMPLE}`);
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'in transit',
      last_update: '2024-08-15T13:40:00Z' });
    // The step not reached yet has no date and is not an event.
    expect(result.events!.map((event) => [event.time, event.description])).toEqual([
      ['2024-08-15T13:40:00Z', 'In Transit'],
      ['2024-08-15T10:05:00Z', 'Picked Up'],
      ['2024-08-15T09:12:00Z', 'Created'],
    ]);
    // The sender's address and the rider stay out.
    expect(JSON.stringify(result)).not.toMatch(/Example Street|Example Rider|ORDER-1001/);
  });

  it('reads the shop, the customer and the days of the delivery window', () => {
    const result = parseShaqReply(raw('found'), SAMPLE);
    expect(result).toMatchObject({ sender_name: 'Example Shop', receiver_name: 'Kofi Example', expected_delivery_from: '2024-08-16', expected_delivery: '2024-08-19' });
    expect(viewerText(result)).not.toContain('Kofi Example');
    const empty = parseShaqReply(changed((parcel) => { parcel.partner = ''; parcel.customerName = null; parcel.eta = null; }), SAMPLE);
    for (const field of ['sender_name', 'receiver_name', 'expected_delivery_from', 'unread_estimates']) expect(empty, field).not.toHaveProperty(field);
    expect(empty.expected_delivery).toBeNull();
    expect(parseShaqReply(changed((parcel) => { parcel.eta = '16 Aug'; }), SAMPLE)).toMatchObject({ expected_delivery: null, unread_estimates: ['data.eta'] });
    expect(parseShaqReply(changed((parcel) => { parcel.status = 'delivered'; }), SAMPLE).expected_delivery).toBeNull();
  });

  it('keeps a wall clock without an offset as one, and reads the newest staged step when the status is not staged', () => {
    const local = changed((parcel) => {
      parcel.status = 'example';
      for (const row of parcel.trackingHistory) if (row.date) row.date = String(row.date).replace('T', ' ').slice(0, 19);
    });
    const result = parseShaqReply(local, SAMPLE);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2024-08-15T13:40:00', last_status_text: 'example' });
    expect(result.events![0]).toMatchObject({ local_time: '2024-08-15T13:40:00', description: 'In Transit' });
    expect(result.events![0]).not.toHaveProperty('time');
    expect(result.current_stage).toBe(result.events!.find((event) => event.stage)?.stage);
    // The reply without its `data` envelope, as the page also reads it.
    const unwrapped = JSON.stringify((JSON.parse(raw('found')) as { data: unknown }).data);
    expect(parseShaqReply(unwrapped, SAMPLE).events).toHaveLength(3);
  });

  it('reads only the tracker’s not-found message as not found, and anything else as unavailable, a challenge or unreadable', async () => {
    const track = (response: Response, number = SAMPLE) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });
    await expect(track(reply(raw('not-found'), 400))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(raw('not-found'), 400))).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(track(reply(raw('not-found')))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track(reply('{"message":"The route v2/en/tracking could not be found."}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('{"message":"Something else"}', 400))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html>Not Found</html>', 404))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(track(reply('', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('', 302))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('<html></html>'))).rejects.toMatchObject({ kind: 'schema' });
    expect(() => parseShaqReply('{"data":{}}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShaqReply(changed((parcel) => { parcel.trackingHistory[1]!.date = '15/08/2024 13:40'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // A package under another number says nothing of this one.
    expect(() => parseShaqReply(raw('found'), 'SQX240816')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const undated = changed((parcel) => { for (const row of parcel.trackingHistory) row.date = null; });
    expect(() => parseShaqReply(undated, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'SQ/1' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEFG' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
