import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseKaribuReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'KP240815';

type Parcel = Record<string, unknown> & { status_history: Record<string, unknown>[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (parcel: Parcel) => void): string => {
  const reply = JSON.parse(raw('found')) as { data: Parcel };
  change(reply.data);
  return JSON.stringify(reply);
};
const reply = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Karibu Parcels HTTP adapter', () => {
  it('asks the tracking form’s lookup for the number and reads the history of a parcel that reached its town', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(raw('found')));
    const result = await carrier(fetcher).track({ number: ' kp-2408 15 ' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}${SAMPLE}`);
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Arrived', last_update: '2024-08-16T07:30:00Z', receiver_address: 'Example Town' });
    expect(result.events!.map((event) => [event.time, event.description, event.location ?? null, event.stage ?? null])).toEqual([
      ['2024-08-16T07:30:00Z', 'Arrived', 'Example Town', 'in_transit'],
      ['2024-08-15T15:20:00Z', 'In Transit', 'Mombasa', 'in_transit'],
      ['2024-08-15T09:05:00Z', 'Assigned', null, null],
      ['2024-08-15T08:40:00Z', 'Accepted', 'Diani', 'accepted'],
      ['2024-08-15T06:12:00Z', 'Booked', 'Diani', 'registered'],
    ]);
    const elsewhere = parseKaribuReply(changed((parcel) => { parcel.to_location = 'Invented Bay'; }), SAMPLE);
    expect(elsewhere.receiver_address).toBe('Invented Bay');
    expect(viewerText(elsewhere)).not.toContain('Invented Bay');
    // The sender's phone stays out.
    expect(JSON.stringify(result)).not.toMatch(/0700000000/);
  });

  it('keeps a wall clock without an offset as one, stages a status by its code or the newest staged step, and reads a delivery', () => {
    const local = changed((parcel) => {
      for (const row of parcel.status_history) row.created_at = String(row.created_at).replace('T', ' ').slice(0, 19);
    });
    const result = parseKaribuReply(local, SAMPLE);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2024-08-16T07:30:00' });
    expect(result.events![0]).toMatchObject({ local_time: '2024-08-16T07:30:00', description: 'Arrived' });
    expect(result.events![0]).not.toHaveProperty('time');
    const assigned = changed((parcel) => { parcel.current_status = 'assigned'; parcel.status_history = parcel.status_history.slice(0, 3); });
    expect(parseKaribuReply(assigned, SAMPLE)).toMatchObject({ current_stage: 'accepted', last_status_text: 'Assigned' });
    const delivered = changed((parcel) => {
      parcel.current_status = 'delivered';
      parcel.status_history.push({ status: 'delivered', created_at: '2024-08-16T12:00:00.000000Z', location: 'Example Town' });
    });
    expect(parseKaribuReply(delivered, SAMPLE)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
    // A code the form does not name keeps its words.
    const other = changed((parcel) => { parcel.current_status = 'returned_to_sender'; });
    expect(parseKaribuReply(other, SAMPLE)).toMatchObject({ current_stage: 'returned', last_status_text: 'returned to sender' });
  });

  it('reads only the tracker’s not-found message as not found, and anything else as invalid, unavailable, a challenge or unreadable', async () => {
    const track = (response: Response, number = SAMPLE) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });
    await expect(track(reply(raw('not-found'), 404))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(raw('not-found'), 404))).recognize!(SAMPLE)).resolves.toEqual({ known: false });
    await expect(track(reply(raw('not-found')))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track(reply('{"success":false,"message":"Invalid input provided.","errors":{"tracking_id":["The tracking id field is required."]}}', 422)))
      .rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(track(reply('{"message":"Not Found"}', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html>Not Found</html>', 404))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(reply('', 429, { 'Retry-After': '30' }))).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    await expect(track(reply('', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('', 302))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(reply('<html></html>'))).rejects.toMatchObject({ kind: 'schema' });
    expect(() => parseKaribuReply('{"success":true,"data":{}}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseKaribuReply(changed((parcel) => { parcel.status_history[0]!.created_at = '15/08/2024 09:12'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // A parcel under another number says nothing of this one.
    expect(() => parseKaribuReply(raw('found'), 'KP240816')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const undated = changed((parcel) => { parcel.status_history = []; });
    expect(() => parseKaribuReply(undated, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'KP/1' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEFG' })).rejects.toMatchObject({ kind: 'invalid_input' });
  });
});
