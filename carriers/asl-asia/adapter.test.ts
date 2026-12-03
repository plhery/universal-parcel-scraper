import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ASL_LOOKUP, ASL_PAGE, ASL_STATUSES, AslTracker, normalizeAslNumber, parseAslReply } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'ASL1000000001';
const json = (body: string, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', ...headers } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data: unknown[]) => JSON.stringify({ status: 200, success: true, data, count: {} });
const entry = (status: string, ...routings: unknown[]) => ({ tracking: NUMBER, success: true, status, routings });
const row = (event: string, created_at: unknown, location = 'Hong Kong') => ({ event, location, created_at });

describe('ASL replies', () => {
  it('reads the rows newest first as instants, delivered when the page says so', () => {
    const result = parseAslReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, description, location }) => [time, description, location ?? null])).toEqual([
      ['2026-03-11T21:20:00Z', 'Delivered', 'Los Angeles, CA, US'],
      ['2026-03-11T15:02:00Z', 'Out for delivery', 'Los Angeles, CA, US'],
      ['2026-03-07T09:45:00Z', 'Arrived at destination country', 'Los Angeles, CA, US'],
      ['2026-03-04T14:10:00Z', 'Departed from origin facility', 'Hong Kong'],
      ['2026-03-02T02:30:00Z', 'Shipment information received', null],
    ]);
    expect(result.events!.every((event) => event.local_time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-11T21:20:00Z', expected_delivery: null });
  });

  it('keeps a row’s offset and stages by the page’s status and the rows', () => {
    const moving = parseAslReply(answer(entry('in-transit', row('Out for delivery', '2026-03-05T08:00:00+08:00'),
      row('Departed from origin facility', '2026-03-04T22:10:00+08:00'))), NUMBER);
    expect(moving).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: '2026-03-05T08:00:00+08:00' });
    expect(parseAslReply(answer(entry('received', row('Weight checked', '2026-03-04T22:10:00Z'))), NUMBER))
      .toMatchObject({ current_stage: 'registered', current_stage_source: 'carrier_map' });
    expect(parseAslReply(answer(entry('exception', row('Departed from origin facility', '2026-03-04T22:10:00Z'))), NUMBER))
      .toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(parseAslReply(answer(entry('exception', row('Returned to sender', '2026-03-04T22:10:00Z'))), NUMBER))
      .toMatchObject({ current_stage: 'returned' });
    expect(parseAslReply(answer(entry('pending', row('Weight checked', '2026-03-04T22:10:00Z'))), NUMBER))
      .toMatchObject({ status: 'unknown', last_status_text: 'Weight checked' });
  });

  it('maps the statuses statuses.json lists', () => {
    expect(statuses.entries.map(({ code, stage }) => [code, stage])).toEqual([...ASL_STATUSES]);
  });

  it('reads the not-found status as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseAslReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ status: 400, message: 'Bad request! Please try again.' }), answer(),
      JSON.stringify({ status: 200, success: false, data: [] }), answer({ ...entry('not-found'), tracking: 'ASL1000000002' })]) {
      expect(() => parseAslReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an entry without rows as without history, and other replies as schema errors', () => {
    expect(() => parseAslReply(answer(entry('received')), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ status: 200, success: true, data: {} }), answer('x'),
      answer({ ...entry('in-transit'), routings: {} }), answer(entry('in-transit', row('Delivered', '2026-03-11 21:20:00'))),
      answer(entry('in-transit', row('Delivered', 'soon')))]) {
      expect(() => parseAslReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeAslNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['AS12', 'ASLASIA', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeAslNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['ASL', 'Advanced & Simple Logistics', 'ASL Global Logistics', 'ASL Asia Limited']) expect(carrierIdFromName(name), name).toBe('asl-asia');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('asl-asia');
  });
});

describe('ASL tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('referer'), headers.get('content-type')])
        .toEqual([ASL_LOOKUP, 'POST', JSON.stringify({ trackings: [NUMBER] }), ASL_PAGE, 'application/json']);
      return reply();
    });
    return { fetcher, tracker: new AslTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads the answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403, { 'Content-Type': 'text/html' })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json(missing, 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(() => new Response(null, { status: 301, headers: { Location: 'https://asl-global.net/' } })).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
