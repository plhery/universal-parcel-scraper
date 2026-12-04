import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseMrCourierReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const rows = reply.result.Details as Record<string, unknown>[];
const withRows = (details: unknown) => JSON.stringify({ ...reply, result: { Details: details } });
const withRow = (fields: Record<string, unknown>) => withRows([{ ...rows[0], ...fields }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mr. Courier', () => {
  it('reads the history newest first at its wall clocks, and leaves wordings no shared rule knows unstaged', () => {
    const result = parseMrCourierReply(found, ' tr 0000 0000 01 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-06T13:18:00', 'Dergesa u dorezua', undefined],
      ['2026-03-06T09:30:00', 'Dergesa ne shperndarje', undefined],
      ['2026-03-06T08:05:00', 'Dergesa ne depo', undefined],
      ['2026-03-05T15:40:00', 'Dergesa u mor nga korrieri', undefined],
      ['2026-03-05T09:12:00', 'Dergesa u regjistrua', undefined],
    ]);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Dergesa u dorezua', last_update: null,
      last_update_local: '2026-03-06T13:18:00', expected_delivery: null });
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('keeps a newest-first list, reads days written day first, strips markup and stages a wording the shared rules know', () => {
    const turned = parseMrCourierReply(withRows([...rows].reverse()), 'TR0000000001');
    expect(turned.events!.map((event) => event.local_time)).toEqual(parseMrCourierReply(found, 'TR0000000001').events!.map((event) => event.local_time));
    expect(parseMrCourierReply(withRow({ date: '06.03.2026 13:18' }), 'TR0000000001').events![0]!.local_time).toBe('2026-03-06T13:18:00');
    expect(parseMrCourierReply(withRow({ date: '6/3/2026' }), 'TR0000000001').events![0]!.local_time).toBe('2026-03-06');
    expect(parseMrCourierReply(withRow({ date: '2026-03-06' }), 'TR0000000001').events![0]!.local_time).toBe('2026-03-06');
    const delivered = parseMrCourierReply(withRows([{ date: '2026-03-06 13:18:00', message: '<b>Delivered</b>' }, ...rows]), 'TR0000000001');
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_status_text: 'Delivered' });
  });

  it('reads the service\'s missing shipment as not found, an empty history as no history, and another error as inconclusive', () => {
    expect(() => parseMrCourierReply(missing, 'ZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMrCourierReply(withRows([]), 'TR0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMrCourierReply(withRow({ message: ' ' }), 'TR0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const refused = JSON.stringify({ success: false, error: { code: 'CUSTOM_EXCEPTION', message: 'Invalid Method' } });
    expect(() => parseMrCourierReply(refused, 'TR0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMrCourierReply(JSON.stringify({ success: false }), 'TR0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read, and a browser check as a challenge', () => {
    for (const body of ['<html></html>', '', '[]', JSON.stringify({ result: {} }), JSON.stringify({ success: true }), withRows({}), withRows(['x']),
      withRow({ date: null }), withRow({ message: 5 }), withRow({ date: '2026-02-30 10:00:00' }), withRow({ date: '2026-03-06 25:00' }),
      withRow({ date: '03/06/26' })]) {
      expect(() => parseMrCourierReply(body, 'TR0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseMrCourierReply('<html><title>Just a moment...</title></html>', 'TR0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('posts the code as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz-0000-0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    const form = Object.fromEntries(new URLSearchParams(String(init!.body)));
    expect(JSON.parse(form.element!)).toEqual({ data: { Method: 'GetTracking', Params: { Code: 'ZZ00000001' } } });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TR0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['MR02;2832', 'ABCDEFGH', 'MR1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TR0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TR0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
