import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { GO_RUSH_PAGE, goRushLookup, GoRushTracker, normalizeGoRushNumber, parseGoRushReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'GR100000001';
const reply = (...history: unknown[]) => JSON.stringify({ trackingNumber: NUMBER, status: 'Info Received', history });

describe('Go Rush replies', () => {
  it('reads the rows the page shows, newest first, up to the delivery', () => {
    const result = parseGoRushReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage ?? null])).toEqual([
      ['2026-03-04T04:22:00Z', 'Completed', 'delivered'],
      ['2026-03-04T01:00:00Z', 'Out For Delivery', 'out_for_delivery'],
      ['2026-03-03T09:00:00Z', 'Return to Warehouse', null],
      ['2026-03-03T05:20:00Z', 'Failed Delivery: Recipient not available', 'failed_attempt'],
      ['2026-03-03T01:10:00Z', 'Out For Delivery', 'out_for_delivery'],
      ['2026-03-03T00:05:00Z', 'At Warehouse', 'in_transit'],
      ['2026-03-02T03:40:00Z', 'Custom Clearance', 'customs'],
      ['2026-03-02T01:15:00Z', 'Info Received', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Completed',
      last_update: '2026-03-04T04:22:00Z', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE|0000000/);
  });

  it('shows a reason without a status as a failure, and reads epoch times', () => {
    const result = parseGoRushReply(reply({ statusHistory: null, reason: 'Wrong address', dateUpdated: Date.UTC(2026, 2, 3, 5) }), NUMBER);
    expect(result.events).toEqual([{ time: '2026-03-03T05:00:00Z', description: 'Failed: Wrong address', provider_code: 'Failed',
      stage: 'failed_attempt', stage_source: 'carrier_map' }]);
  });

  it('reads a booked number without shown rows as without history, and invalid replies as schema errors', () => {
    for (const body of [reply(), JSON.stringify({ trackingNumber: NUMBER }), reply({ statusHistory: 'Assigned', reason: 'N/A', dateUpdated: '2026-03-03T00:00:00Z' })]) {
      expect(() => parseGoRushReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', JSON.stringify({ trackingNumber: NUMBER, history: {} }), reply('x'),
      reply({ statusHistory: 'Completed', dateUpdated: '2026-03-03 10:00:00' }), reply({ statusHistory: 'Completed', dateUpdated: 'soon' })]) {
      expect(() => parseGoRushReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 32 letters, digits and dashes with a digit', () => {
    expect(normalizeGoRushNumber(` ${NUMBER} `)).toBe(NUMBER);
    for (const other of ['GR123', 'GORUSHBN', 'GR 100000001', '1'.repeat(33)]) {
      expect(() => normalizeGoRushNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Go Rush tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([goRushLookup(NUMBER), GO_RUSH_PAGE]);
      return answer();
    });
    return { fetcher, tracker: new GoRushTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };
  const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

  it('asks the service the home page asks and reads its answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(() => new Response('<html></html>', { status: 404 })).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(() => new Response('<html></html>')).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    for (const [status, kind] of [[403, 'challenge'], [429, 'rate_limited'], [410, 'transport']] as const) {
      await expect(tracker(json('{}', status)).tracker.fetch(NUMBER), String(status)).rejects.toMatchObject({ kind });
    }
  });
});
