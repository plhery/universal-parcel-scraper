import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, MangaFreightTracker, normalizeMangaFreightNumber, parseMangaFreightReply } from './adapter.js';

// A made-up number in a shape the page's form takes. The lookup answers `[]` for a number the firm holds nothing under.
const UNKNOWN = 'TSB0000000001';
const event = (id: number, name: string, created_at: string, extra: Record<string, unknown> = {}) => ({ id, event: name, created_at, ...extra });
// A synthetic found reply in the shape the page reads: events in no set order, with the driver's comings and goings, an
// edit, a withdrawn assignment and the details the page shows on a failed attempt.
const FOUND = JSON.stringify([
  event(7, 'complete', '2026-11-20T02:15:00.000000Z', { assignee: 'driver-b' }),
  event(1, 'create', '2026-11-17T21:00:00.000000Z'),
  event(2, 'assign', '2026-11-17T22:00:00.000000Z', { assignee: 'driver-a' }),
  event(3, 'unassign', '2026-11-18T01:00:00.000000Z', { assignee: 'driver-a' }),
  event(4, 'assign', '2026-11-18T01:05:00.000000Z', { assignee: 'driver-b' }),
  event(5, 'updated', '2026-11-18T01:06:00.000000Z'),
  event(6, 'accept', '2026-11-18T03:00:00.000000Z', { assignee: 'driver-b' }),
  event(8, 'assignee_near', '2026-11-20T02:00:00.000000Z', { assignee: 'driver-b' }),
  event(9, 'activate', '2026-11-19T20:00:00+13:00', { assignee: 'driver-b' }),
  event(10, 'fail', '2026-11-19T00:30:00.000000Z', { task_details: { metafields: { 'instructions:instructions': 'Leave at the door' } } }),
  event(11, 'restart', '2026-11-19T01:00:00.000000Z'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Manga Freight', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Manga Freight', 'Manga Freight Limited']) expect(carrierIdFromName(name), name).toBe('manga-freight');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('manga-freight');
  });

  it('asks the lookup as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('[]'));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://manga.tsbcentral.co.nz/api/task-events?order=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', Referer: `https://manga.tsbcentral.co.nz/tracking-embed?order=${UNKNOWN}` } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await adapter(environment(fetcher)).track({ number: '#9699' }).catch(() => undefined);
    expect(String(fetcher.mock.calls.at(-1)![0])).toBe('https://manga.tsbcentral.co.nz/api/task-events?order=%239699');
  });

  it('reads the events as the page shows them, newest first, with its titles and stages', () => {
    const result = parseMangaFreightReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment Delivered Successfully', last_update: '2026-11-20T02:15:00.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map((item) => [item.time, item.provider_code, item.description, item.stage])).toEqual([
      ['2026-11-20T02:15:00.000Z', 'complete', 'Shipment Delivered Successfully', 'delivered'],
      ['2026-11-19T07:00:00.000Z', 'activate', 'Out for Delivery', 'out_for_delivery'],
      ['2026-11-19T01:00:00.000Z', 'restart', 'Delivery Reattempt Scheduled', 'failed_attempt'],
      ['2026-11-19T00:30:00.000Z', 'fail', 'Delivery Attempt Unsuccessful', 'failed_attempt'],
      ['2026-11-18T03:00:00.000Z', 'accept', 'Package Picked Up by Driver', 'accepted'],
      ['2026-11-18T01:05:00.000Z', 'assign', 'Shipment Assigned to Manga Freight', 'registered'],
      ['2026-11-17T21:00:00.000Z', 'create', 'Shipment Created', 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/driver-/);
    expect(result.delivery_note).toBe('Leave at the door');
    expect(viewerText(result)).not.toContain('Leave at the door');
    // The page shows them under a failed attempt alone.
    const untried = (JSON.parse(FOUND) as Record<string, unknown>[]).map((item) => (item.event === 'fail' ? { ...item, event: 'accept' } : item));
    expect(parseMangaFreightReply(JSON.stringify(untried), UNKNOWN)).not.toHaveProperty('delivery_note');
  });

  it('keeps an assignment made after a withdrawal of the same driver, titles unnamed events, and keeps clocks without an offset', () => {
    const result = parseMangaFreightReply(JSON.stringify([
      event(1, 'assign', '2026-11-18 09:00:00', { assignee: 'driver-a' }),
      event(2, 'unassign', '2026-11-18 08:00:00', { assignee: 'driver-a' }),
      event(3, 'arrived_at_depot', '2026-11-18 10:30:00'),
      event(4, 'pickup_scan', '2026-11-18 11:00:00'),
    ]), UNKNOWN);
    expect(result.events!.map((item) => [item.local_time, item.description])).toEqual([
      ['2026-11-18T11:00:00', 'Pickup scan'],
      ['2026-11-18T10:30:00', 'Arrived at depot'],
      ['2026-11-18T09:00:00', 'Shipment Assigned to Manga Freight'],
    ]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-11-18T11:00:00' });
    for (const item of result.events!) expect(item).not.toHaveProperty('time');
  });

  it('reads a task with only hidden events as listed without a history', () => {
    const body = JSON.stringify([event(1, 'updated', '2026-11-18T01:00:00Z'), event(2, 'assignee_away', '2026-11-18T02:00:00Z')]);
    expect(() => parseMangaFreightReply(body, UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads a malformed reply as not found', () => {
    const read = (body: string) => () => parseMangaFreightReply(body, UNKNOWN);
    expect(read('{"message":"No order number specified."}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('["x"]')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([event(1, '', '2026-11-18T01:00:00Z')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([event(1, 'create', '18/11/2026')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(JSON.stringify([event(1, 'create', '2026-02-30 08:15:00')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as one, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"message":"Too Many Attempts."}', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new MangaFreightTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    const missing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new MangaFreightTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the page’s form refuses', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TSB', '#', '#ABC', '1234567890', 'ZZ1234567', `${UNKNOWN}&order=x`, `TSB${'1'.repeat(31)}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeMangaFreightNumber('akl1 23456')).toBe('AKL123456');
  });
});
