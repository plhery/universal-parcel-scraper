import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeScanGlobalNumber, parseScanGlobalReply, SCAN_GLOBAL_PAGE, scanGlobalLookup, scanGlobalStage,
  ScanGlobalTracker } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const tooShort = fixture('too-short.json');
const NUMBER = 'SGL0000000042';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const milestone = (milestoneName: unknown, time: unknown, location: unknown = { actualCountryCode: 'DK', actualName: 'AARHUS' }) =>
  ({ milestoneName, location, time, containerNo: null });
const booking = (allMilestones: unknown, header: Record<string, unknown> = { backboneRef: NUMBER, houseNo: NUMBER }) =>
  ({ header, milestones: { lastStatus: null, allMilestones } });
const reply = (results: unknown[], totalCount: unknown = results.length, errors: unknown[] = []) =>
  JSON.stringify({ result: { pageNumber: 1, pageSize: 10, totalCount, results }, errors, requestId: 'x' });

describe('Scan Global Logistics replies', () => {
  it('reads the booking under the number, one row per name, place and instant, at the offset its two clocks differ by', () => {
    expect(parseScanGlobalReply(found, NUMBER)).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      last_status_text: 'ARRIVED DESTINATION TERMINAL', last_update: '2026-03-04T15:50:00-06:00', expected_delivery: null, weight_kg: 240,
      events: [
        { time: '2026-03-04T15:50:00-06:00', description: 'ARRIVED DESTINATION TERMINAL', location: 'CHICAGO, IL, US', stage: 'in_transit', stage_source: 'wording:language' },
        { time: '2026-03-04T11:15:00+01:00', description: 'DEPARTED ORIGIN AIRPORT/PORT/TERMINAL', location: 'COPENHAGEN, DK', stage: 'in_transit', stage_source: 'wording:language' },
        { time: '2026-03-03T13:40:00+01:00', description: 'PICKED UP', location: 'KASTRUP, DK', stage: 'accepted', stage_source: 'wording:language' },
        { time: '2026-03-02T09:05:00+01:00', description: 'BOOKING RECEIVED', location: 'COPENHAGEN, DK', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-03-02T09:00:00+01:00', description: 'TRANSPORT ORDER SUBMITTED TO SGL', location: 'COPENHAGEN, DK', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    expect(parseScanGlobalReply(found, 'sgl 0000000042')).toMatchObject({ last_update: '2026-03-04T15:50:00-06:00' });
  });

  it('keeps the UTC clock when the local one is missing or no whole offset from it', () => {
    const rows = [
      milestone('DEPARTED', { actualUtc: '2026-03-04T10:15:00Z', actualLocal: null }),
      milestone('ARRIVED', { actualUtc: '2026-03-05T10:15:00.000+00:00', actualLocal: '2026-03-05T10:22:00+00:00' }),
      milestone('ARRIVED AT TRANSSHIPMENT', { actualUtc: '2026-03-04T20:00:00+00:00', actualLocal: '2026-03-05T01:30:00+00:00' }),
    ];
    expect(parseScanGlobalReply(reply([booking(rows)]), NUMBER).events!.map(({ time }) => time))
      .toEqual(['2026-03-05T10:15:00Z', '2026-03-05T01:30:00+05:30', '2026-03-04T10:15:00Z']);
  });

  it('reads an empty search as not found, and a refused or partial one as inconclusive', () => {
    expect(() => parseScanGlobalReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [tooShort, reply([], 3), reply([], 0, [{ errorCode: 'ErrorTooManyRecords' }])]) {
      expect(() => parseScanGlobalReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads only the booking whose shipment or house number is the number', () => {
    const rows = [milestone('PICKED UP', { actualUtc: '2026-03-03T12:40:00+00:00' })];
    expect(parseScanGlobalReply(reply([{ ...booking(rows), goods: { totalWeightInKg: 0 } }]), NUMBER)).not.toHaveProperty('weight_kg');
    expect(parseScanGlobalReply(reply([booking(rows, { backboneRef: 'SGL0000000043', houseNo: NUMBER })]), NUMBER))
      .toMatchObject({ current_stage: 'accepted', last_update: '2026-03-03T12:40:00Z' });
    for (const results of [[booking(rows, { backboneRef: `${NUMBER}0`, houseNo: null, masterNo: NUMBER })], [booking(rows), booking(rows)]]) {
      expect(() => parseScanGlobalReply(reply(results), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a booking without an actual milestone as without history, and other replies as schema errors', () => {
    for (const rows of [[], null, [milestone('DELIVERED', { actualUtc: null, estimatedUtc: '2026-03-06T18:00:00+00:00' })]]) {
      expect(() => parseScanGlobalReply(reply([booking(rows)]), NUMBER), JSON.stringify(rows)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', JSON.stringify({ result: null, errors: [] }), reply([{}]), reply([booking({})]),
      reply([booking(['x'])]), reply([booking([milestone('ARRIVED', 'soon')])]), reply([booking([milestone('ARRIVED', { actualUtc: '2026-02-30T10:00:00Z' })])])]) {
      expect(() => parseScanGlobalReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('records the milestone names seen, with their stages', () => {
    for (const { wording, stage } of statuses.entries) expect(scanGlobalStage(wording)?.stage, wording).toBe(stage);
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeScanGlobalNumber(' sgl 0000000042 ')).toBe(NUMBER);
    expect(normalizeScanGlobalNumber('UCI-7002 6387')).toBe('UCI-70026387');
    for (const other of ['1234', 'SCANGLOBAL', 'SGL/0000000042', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeScanGlobalNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s name and claims no shape', () => {
    expect(carrierIdFromName('Scan Global Logistics')).toBe('scan-global-logistics');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('scan-global-logistics');
  });
});

describe('Scan Global Logistics tracker', () => {
  const tracker = (...replies: (() => Response)[]) => {
    let asked = 0;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, new Headers(init?.headers).get('referer')]).toEqual([scanGlobalLookup(NUMBER), 'GET', SCAN_GLOBAL_PAGE]);
      return replies[asked++]!();
    });
    return { fetcher, tracker: new ScanGlobalTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('searches the number as the page does', async () => {
    expect(scanGlobalLookup(NUMBER)).toBe(`https://tracking-api.scangl.com/api/bookings?searchText=${NUMBER}&pageNumber=1&pageSize=10`);
    const { fetcher, tracker: subject } = tracker(json(found));
    await expect(subject.fetch(NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('answers not found on an empty search, and reads a refused search as inconclusive', async () => {
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(json(tooShort, 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and failed answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html></html>', 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
