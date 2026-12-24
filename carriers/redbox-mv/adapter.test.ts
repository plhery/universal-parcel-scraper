import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeRedboxNumber, parseRedboxReply, redboxLookup, redboxPage, RedboxTracker } from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'RB2603010001';

describe('Redbox replies', () => {
  it('reads the log newest first, once each, staged by its wording, with the parties and without remarks', () => {
    const result = parseRedboxReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location, stage])).toEqual([
      ['2026-03-09T09:32:00Z', 'Delivered', 'Male', 'delivered'],
      ['2026-03-09T07:05:00Z', 'Out for delivery', 'Male', 'out_for_delivery'],
      ['2026-03-07T09:40:00Z', 'Arrived at Male', 'Male', expect.any(String)],
      ['2026-03-05T02:00:00Z', 'Departed origin', 'Shenzhen', expect.any(String)],
      ['2026-03-03T10:15:00Z', 'Received at origin warehouse', 'Shenzhen', expect.any(String)],
      ['2026-03-01T06:30:00Z', 'Order created', undefined, expect.anything()],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: '2026-03-09T09:32:00Z',
      delivered_at: '2026-03-09T09:32:00Z', expected_delivery: null, service_name: 'Air' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result).toMatchObject({ sender_name: 'Example Store', receiver_name: 'Example Recipient', receiver_address: 'Example House, Male' });
    expect(viewerText(result)).not.toMatch(/Example (?:Recipient|House)/);
    expect(JSON.stringify(result)).not.toMatch(/Example Street|7000000|Rider/);
    // Another number names the parcel's own; a time without an offset is a wall clock; a number counts milliseconds.
    const other = parseRedboxReply(JSON.stringify({ tracking_number: NUMBER, tracking_logs: [{ timestamp: '2026-03-09 19:02:00', description: 'Delivered' },
      { timestamp: Date.parse('2026-03-08T01:00:00Z'), description: 'Out for delivery' }] }), 'RB-77');
    expect(other.canonical_tracking_number).toBe(NUMBER);
    expect(other.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2026-03-09T19:02:00', '2026-03-08T01:00:00Z']);
  });

  it('reads a parcel without a log as listed without history, and other replies as unreadable', () => {
    expect(() => parseRedboxReply(JSON.stringify({ tracking_number: NUMBER, tracking_logs: [] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ tracking_number: NUMBER, tracking_logs: {} }),
      JSON.stringify({ tracking_number: NUMBER, tracking_logs: [{ description: 'Delivered', timestamp: '09/03/2026' }] }),
      JSON.stringify({ tracking_number: NUMBER, tracking_logs: [{ description: 'Delivered', timestamp: 1_741_500_000 }] })]) {
      expect(() => parseRedboxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 4 to 40 letters, digits and dashes with a digit', () => {
    expect(normalizeRedboxNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const other of ['R1', 'REDBOX', 'RB 2603', `${NUMBER}/..`, '1'.repeat(41)]) {
      expect(() => normalizeRedboxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Redbox tracker', () => {
  const tracker = (fetcher: typeof fetch) => new RedboxTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([redboxLookup(NUMBER), redboxPage(NUMBER)]);
    return response();
  });

  it('asks the number on the page\'s API, and reads its not-found answer', async () => {
    await expect(tracker(site(() => new Response(found))).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(site(() => new Response(missing, { status: 404, headers: { 'Content-Type': 'application/json' } }))).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'not_found' });
    for (const [response, kind] of [[new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }), 'transport'],
      [new Response('', { status: 429 }), 'rate_limited'], [new Response('', { status: 403 }), 'challenge']] as const) {
      await expect(tracker(site(() => response)).fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
  });
});
