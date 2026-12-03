import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeQuickTrackNumber, parseQuickTrackReply, QUICKTRACK_PAGE, quickTrackLookup, QuickTrackTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'QT1000000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data: unknown[]) => JSON.stringify({ code: 200, data, msg: '请求成功', success: true });

describe('QuickTrack Global replies', () => {
  it('reads the entry’s rows newest first on their wall clocks, delivered when the page says so', () => {
    const result = parseQuickTrackReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-11T14:20:00', 'Package handed to the final delivery partner', 'Los Angeles,US'],
      ['2026-03-04T22:10:00', 'Departed from origin airport', 'Shenzhen,CN'],
      ['2026-03-02T09:30:00', 'Shipment information received', null],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Package handed to the final delivery partner', last_update: null, last_update_local: '2026-03-11T14:20:00' });
  });

  it('stages an entry the page does not call delivered by its rows', () => {
    const rows = [{ trackDate: '2026-03-04 22:10:00', trackContent: 'Departed from origin airport', trackLocation: 'Shenzhen' },
      { trackDate: '2026-03-05 08:00:00', trackContent: 'Out for delivery', trackLocation: '' }];
    expect(parseQuickTrackReply(answer({ trackStatus: 1, trackDetails: rows }), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
  });

  it('reads an empty answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseQuickTrackReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ code: 500, data: null, msg: 'error', success: false }),
      answer({ trackNo: 'QT1000000002', trackStatus: 1, trackDetails: [] })]) {
      expect(() => parseQuickTrackReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an entry without rows as without history, and other replies as schema errors', () => {
    expect(() => parseQuickTrackReply(answer({ trackStatus: 0, trackDetails: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, success: true, data: {} }), answer('x'), answer({ trackDetails: {} }),
      answer({ trackDetails: [{ trackDate: 'soon', trackContent: 'Delivered' }] })]) {
      expect(() => parseQuickTrackReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeQuickTrackNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['QT12', 'QUICKTRACK', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeQuickTrackNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['QuickTrack Global', 'QuickTrack', 'QuickTrack Logistics', 'Quick Track Global']) expect(carrierIdFromName(name), name).toBe('quicktrack-global');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('quicktrack-global');
  });
});

describe('QuickTrack Global tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([quickTrackLookup(NUMBER), QUICKTRACK_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new QuickTrackTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(quickTrackLookup(NUMBER)).toBe(`https://app.dropshipchinapro.com/api/quickTrack/query?trackNo=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
