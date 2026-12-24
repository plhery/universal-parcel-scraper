import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseVipexReply } from './parser.js';

// The synthetic reply's code.
const SAMPLE = 'VX24081517';

type Parcel = Record<string, unknown> & { timeline: { label: string; occurredAt: string }[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (parcel: Parcel) => void): string => {
  const reply = JSON.parse(raw('found')) as { data: Parcel };
  change(reply.data);
  return JSON.stringify(reply);
};
const reply = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('VIPex HTTP adapter', () => {
  it('asks the parcel page’s lookup for the code and reads the parcel waiting at its destination office', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(raw('found')));
    const result = await carrier(fetcher).track({ number: ' vx-2408 1517 ' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}${SAMPLE}`);
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      last_status_text: 'At destination office', last_update: '2024-08-15T21:05:00Z', pickup_point: 'Kumasi Asafo', receiver_name: 'Ama E******' });
    expect(result.events!.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2024-08-15T21:05:00Z', 'Reached destination office', 'ready_for_pickup'],
      ['2024-08-15T13:40:00Z', 'Sent', 'in_transit'],
      ['2024-08-15T09:12:00Z', 'Registered', 'accepted'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/Example/);
    expect(viewerText(result)).not.toMatch(/Ama/);
    // The amounts to pay stay out.
    expect(JSON.stringify(result)).not.toMatch(/Cedis/);
  });

  it('reads a parcel on its way, and the page’s journey times when the timeline is empty', () => {
    const sent = changed((parcel) => {
      parcel.status = { label: 'Sent' };
      delete parcel.reachedDestinationAt;
      parcel.timeline.pop();
    });
    expect(parseVipexReply(sent, SAMPLE)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Sent' });
    expect(parseVipexReply(sent, SAMPLE)).not.toHaveProperty('pickup_point');
    // Of a name of one word the page shows two letters.
    const single = changed((parcel) => { parcel.receiver = { ...parcel.receiver as object, name: 'Example' }; });
    expect(parseVipexReply(single, SAMPLE).receiver_name).toBe('Ex*****');
    const bare = changed((parcel) => {
      parcel.timeline = [];
      parcel.status = {};
    });
    expect(parseVipexReply(bare, SAMPLE)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Reached destination office' });
    expect(parseVipexReply(bare, SAMPLE).events).toHaveLength(3);
    // An unmapped status label gives way to the newest staged step.
    const other = changed((parcel) => { parcel.status = { label: 'Example status' }; });
    expect(parseVipexReply(other, SAMPLE)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Example status' });
    // The reply without its `data` envelope, as the page also reads it.
    const unwrapped = JSON.stringify((JSON.parse(raw('found')) as { data: unknown }).data);
    expect(parseVipexReply(unwrapped, SAMPLE).events).toHaveLength(3);
  });

  it('reads only the tracker’s not-found message as not found, and anything else as unavailable, a challenge or unreadable', async () => {
    const track = (response: Response, number = SAMPLE) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });
    await expect(track(reply(raw('not-found'), 404))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(raw('not-found'), 404))).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(track(reply('{"error":{"message":"Route not found"}}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html>Not Found</html>', 404))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(track(reply('', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('', 302))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('<html></html>'))).rejects.toMatchObject({ kind: 'schema' });
    expect(() => parseVipexReply('{"data":{}}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseVipexReply(changed((parcel) => { parcel.timeline[0]!.occurredAt = '15/08/2024 09:12'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // A parcel under another code says nothing of this one.
    expect(() => parseVipexReply(raw('found'), 'VX24081518')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const undated = changed((parcel) => {
      parcel.timeline = [];
      delete parcel.processingTime;
      delete parcel.sentTime;
      delete parcel.reachedDestinationAt;
    });
    expect(() => parseVipexReply(undated, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'VX/1' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEFG' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
