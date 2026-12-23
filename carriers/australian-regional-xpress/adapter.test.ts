import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { UpstreamNetworkError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { ARX_LOOKUP, ArxTracker, normalizeArxNumber, parseArx } from './adapter.js';
import { statusMap } from './status.js';

const NUMBER = 'ARX0000000001';
const history = readFileSync(new URL('./fixtures/history.json', import.meta.url), 'utf8');
const [parcel] = JSON.parse(history) as [{ trackingEvents: Record<string, unknown>[] } & Record<string, unknown>];
const reply = (change: Record<string, unknown>) => JSON.stringify([{ ...parcel, ...change }]);
const row = (eventDetails: string, trackEventDateOccured: unknown = '2026-03-02 16:05') => ({ eventDetails, trackEventDateOccured, location: '', statusCode: 'EX' });

describe('Australian Regional Xpress replies', () => {
  it('reads the scans on Sydney\'s clock, in and out of summer time, newest first', () => {
    const zone = { time_zone: 'Australia/Sydney', time_zone_basis: 'carrier' };
    expect(parseArx(history, NUMBER)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_status_text: 'Delivered',
      last_update: '2026-04-07T11:42:00+10:00', delivered_at: '2026-04-07T11:42:00+10:00', expected_delivery: null, timezone: 'Australia/Sydney',
      events: [
        { time: '2026-04-07T11:42:00+10:00', ...zone, description: 'Delivered', location: 'Exampletown', provider_code: 'EX2', stage: 'delivered', stage_source: 'wording:language' },
        { time: '2026-03-03T09:20:00+11:00', ...zone, description: 'In Transit', location: 'Exampletown', provider_code: 'EX1', stage: 'in_transit', stage_source: 'wording:language' },
        { time: '2026-03-02T16:05:00+11:00', ...zone, description: 'Manifest Allocated', provider_code: 'MA', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
  });

  it('reads a list in either order alike, scans of one minute included', () => {
    const rows = [row('Manifest Allocated'), row('First'), row('Second'), row('Delivered', '2026-03-04 10:00')];
    const wordings = (trackingEvents: unknown[]) => parseArx(reply({ trackingEvents }), NUMBER).events!.map((event) => event.description);
    expect(wordings(rows)).toEqual(['Delivered', 'Second', 'First', 'Manifest Allocated']);
    expect(wordings([...rows].reverse())).toEqual(wordings(rows));
  });

  it('leaves a wording nothing reads without a stage, and keeps the stage before it', () => {
    const result = parseArx(reply({ trackingEvents: [row('Manifest Allocated'), row('Zzyzx', '2026-03-03 08:00')] }), NUMBER);
    expect(result).toMatchObject({ current_stage: 'registered', last_status_text: 'Zzyzx' });
    expect(result.events![0]).not.toHaveProperty('stage');
    expect(statusMap.stage('MA', 'manifest allocated')).toBe('registered');
    expect(statusMap.stage('MA', 'zzyzx')).toBeUndefined();
  });

  it('tells a number ARX does not hold, a parcel without scans and another parcel apart', () => {
    expect(() => parseArx('[]', NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const trackingEvents of [[], null]) {
      expect(() => parseArx(reply({ trackingEvents }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
    expect(() => parseArx(history, 'ARX0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseArx(JSON.stringify([parcel, parcel]), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a changed reply', () => {
    for (const body of ['<html></html>', '{}', '[{}]', '[null]', reply({ trackingEvents: 'none' }), reply({ trackingEvents: [null] }), reply({ trackingEvents: [row('')] }),
      reply({ trackingEvents: [row('Delivered', null)] }), reply({ trackingEvents: [row('Delivered', '02/03/2026 16:05')] }), reply({ trackingEvents: [row('Delivered', '2026-02-30 16:05')] })]) {
      expect(() => parseArx(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes letters and digits, upper-cased and without spaces', () => {
    expect(normalizeArxNumber(' arx 0000 000 001 ')).toBe(NUMBER);
    for (const other of ['ARX', 'ARXABC', '12345', `${NUMBER}/..`, '1'.repeat(31)]) {
      expect(() => normalizeArxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Australian Regional Xpress tracker', () => {
  const tracker = (fetcher: typeof fetch) => new ArxTracker({ fetcher, recorder: NOOP_RECORDER });

  it('asks for the number as the form does', async () => {
    const site = vi.fn<typeof fetch>(async () => new Response(history));
    await expect(tracker(site).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(site).toHaveBeenCalledOnce();
    const [url, init] = site.mock.calls[0]!;
    expect([String(url), init?.method, init?.body]).toEqual([ARX_LOOKUP, 'PUT', `["${NUMBER}"]`]);
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
  });

  it('keeps a refusal, a rate limit and a moved tracker apart from a missing parcel', async () => {
    for (const [status, kind] of [[429, 'rate_limited'], [403, 'challenge'], [302, 'transport'], [500, 'indeterminate']] as const) {
      await expect(tracker(async () => new Response('[]', { status })).fetch(NUMBER), kind).rejects.toMatchObject({ kind });
    }
  });

  it('asks once more when the site was not reached', async () => {
    const site = vi.fn<typeof fetch>().mockRejectedValueOnce(new UpstreamNetworkError('ARX', 'reset')).mockResolvedValueOnce(new Response(history));
    await expect(tracker(site).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(site).toHaveBeenCalledTimes(2);
  });
});
