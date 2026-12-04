import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeXpCourierNumber, parseXpCourierReply, XpCourierTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// A made-up number; the not-found reply is the tracker's own for it, the found one is synthetic.
const UNKNOWN = 'XP0000000001';
const FOUND = fixture('found.json');
const NOT_FOUND = fixture('not-found.json');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const events = (rows: unknown[]) => JSON.stringify({ events: rows });

describe('XP Courier', () => {
  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('XP Courier')).toBe('xp-courier');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('xp-courier');
  });

  it('asks the lookup the tracking page asks and reads its 404 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND, 404));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.xpcourier.gr/api/track?identifier=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('reads the statuses newest first in the page’s wording, a repeated row once', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.description, event.stage])).toEqual([
      ['2026-11-19T12:41:07.000Z', '29', 'ΠΑΡΑΔΟΘΗΚΕ', 'delivered'],
      ['2026-11-19T06:02:15.000Z', '24', 'ΑΝΑΤΕΘΕΙΜΕΝΗ ΓΙΑ ΠΑΡΑΔΟΣΗ', 'out_for_delivery'],
      ['2026-11-18T21:30:44.000Z', '116', 'ΑΦΙΞΗ ΣΤΟ ΣΤΑΘΜΟ ΠΑΡΑΔΟΣΗΣ', 'in_transit'],
      ['2026-11-18T16:12:09.000Z', '10', 'ΟΛΟΚΛΗΡΩΜΕΝΗ ΠΑΡΑΓΓΕΛΙΑ', 'in_transit'],
      ['2026-11-18T13:55:31.000Z', '8', 'ΟΛΟΚΛΗΡΩΣΗ ΠΑΡΑΛΑΒΗΣ', 'accepted'],
      ['2026-11-18T08:20:00.000Z', '2', 'ΕΠΙΒΕΒΑΙΩΜΕΝΗ ΠΑΡΑΓΓΕΛΙΑ', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: '29',
      last_update: '2026-11-19T12:41:07.000Z', expected_delivery: null });
  });

  it('keeps a time without an offset as its wall clock, and an unknown code without a stage', () => {
    const result = parseXpCourierReply(events([{ Status: 999, ExecutedOn: '2026-11-20T09:15:00' },
      { Status: 28, ExecutedOn: '2026-11-19T14:00:00' }]));
    expect(result.events![0]).toMatchObject({ local_time: '2026-11-20T09:15:00', provider_code: '999', description: '999' });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_update: null, last_update_local: '2026-11-20T09:15:00' });
  });

  it('reads an empty list as no history, and never a malformed or challenged reply as not found', () => {
    expect(() => parseXpCourierReply('{"events":[]}')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const read = (body: string) => () => parseXpCourierReply(body);
    expect(read('{"error":"service_unavailable"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(events([{ Status: '29', ExecutedOn: '2026-11-19T12:41:07Z' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(events([{ Status: 29, ExecutedOn: 'yesterday' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(events([{ Status: 29, ExecutedOn: '2026-02-30T10:00:00' }]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html><h1>502 Bad Gateway</h1></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, another status as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"error":"too_many_requests"}', 429));
    await expect(new XpCourierTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', 404));
    await expect(new XpCourierTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['X1', 'XP/0001', 'ABCDEFG', '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeXpCourierNumber('xp 0000000001')).toBe(UNKNOWN);
  });
});
