import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { decodeText } from '../../core/transport/index.js';
import { adapter, UN_LINE_LOOKUP, unLineBody, UnLineTracker } from './adapter.js';
import { normalizeUnLineNumber, parseUnLinePage } from './parser.js';
import { statusMap, unLineStage } from './status.js';

// The public sample on TrackShip's Un-line page, and a number the tracker does not hold.
const NUMBER = '60116971';
const UNKNOWN = '60116970';
type Name = 'found' | 'not-found';
const bytes = (name: Name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url));
const page = (name: Name) => decodeText(bytes(name), 'gb18030');
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html' }, ...init });

describe('Un-line numbers', () => {
  it('takes the company’s names and refuses what is no tracking number', () => {
    for (const name of ['Un-line', 'Global Un-line Express', 'Un-line Express']) expect(carrierIdFromName(name), name).toBe('un-line');
    expect(normalizeUnLineNumber(' 6011-6971 ')).toBe(NUMBER);
    for (const number of ['1', 'UNLINE', '60116', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(31)]) {
      expect(() => normalizeUnLineNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Un-line tracking lookup', () => {
  it('posts the whole number as the page’s form does, over plain HTTP, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new UnLineTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 6011 6971 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(UN_LINE_LOOKUP);
    expect(new URL(String(url)).protocol).toBe('http:');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: unLineBody(NUMBER),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(unLineBody(NUMBER)).toBe(`WLYD=${NUMBER}`);
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'un-line', step: 'direct', outcome: 'ok' }));
  });

  it('reads the scans on their wall clocks, newest first, staged by the carrier’s map', () => {
    const result = parseUnLinePage(page('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2023-01-11T19:01', expected_delivery: null });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2023-01-11T19:01', 'Thailand', 'Delivered', 'delivered'],
      ['2023-01-09T18:14', 'Thailand', 'Received at Operations Facility', 'in_transit'],
      ['2023-01-07T14:47', 'Nanning', 'Departed Operations facility', 'in_transit'],
      ['2023-01-05T16:49', 'Nanning', 'Departed Operations facility', 'in_transit'],
      ['2023-01-03T17:41', 'Guangzhou', 'Departed Operations facility', 'in_transit'],
      ['2022-12-31T17:24', 'Shenzhen', 'Departed Operations facility', 'in_transit'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // Scans out of order, or repeated, come back newest first once.
    const rows = [...page('found').matchAll(/<tr bgcolor="#(?:eceef2|ffeedd)">[\s\S]*?<\/tr>/g)].map((row) => row[0]);
    const shuffled = page('found').replace(rows[0]!, '').replace(rows[5]!, `${rows[5]}${rows[0]}${rows[0]}`);
    expect(parseUnLinePage(shuffled, NUMBER).events).toEqual(result.events);
    // An activity the map does not know falls to the shared wording rules, else leaves the scan unstaged.
    const unread = parseUnLinePage(page('found').replace(rows[0]!, '').replace(rows[1]!, rows[1]!.replace('Received at Operations Facility', 'Held')), NUMBER);
    expect(unread).toMatchObject({ status: 'in_transit', last_status_text: 'Held', last_update_local: '2023-01-09T18:14' });
    expect(unread.events![0]).not.toHaveProperty('stage');
  });

  it('reads a page for another number as indeterminate, not as the parcel asked', () => {
    expect(() => parseUnLinePage(page('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads only the tracker’s own message as not found, anything else as a failure', async () => {
    expect(() => parseUnLinePage(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseUnLinePage('<html>maintenance</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseUnLinePage(page('found').replace('2023-01-11 19:01', '2023-02-30 19:01'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const empty = page('found').replace(/<tr bgcolor="#(?:eceef2|ffeedd)">[\s\S]*?<\/tr>/g, '');
    expect(() => parseUnLinePage(empty, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const lookup = (body: BodyInit, init?: ResponseInit) => new UnLineTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(bytes('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(bytes('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>404 Not Found</title></html>', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(bytes('found')));
    await expect(new UnLineTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found')));
    await expect(new UnLineTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
    const fetcher = vi.fn<typeof fetch>();
    await expect(new UnLineTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes by the same lookup, and maps the activities it has seen', async () => {
    expect(adapter({ fetcher: vi.fn<typeof fetch>(), recorder: NOOP_RECORDER } as never))
      .toMatchObject({ id: 'un-line', steps: ['direct', 'retry'], recordsSteps: true });
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(unLineStage('  DELIVERED ')).toBe('delivered');
    expect(statusMap.stage(null, 'departed operations facility')).toBe('in_transit');
    expect(statusMap.stage(null, 'held')).toBeUndefined();
  });
});
