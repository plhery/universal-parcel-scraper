import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { normalizeDduExpressNumber, parseDduExpress } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic shipment's number and the invented number DDU Express's page answered as unknown.
const NUMBER = '99999925';
const UNKNOWN = '99999917';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const DELIVERED = fixture('delivered');
const NOT_FOUND = fixture('not-found');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The synthetic panel with its scan rows replaced.
const withRows = (rows: string) => DELIVERED.replace(/(<table[^>]*class="status-table">[\s\S]*?<\/tr>)[\s\S]*?(<\/table>)/, `$1${rows}$2`);
const row = (day: string, time: string, place: string, activity: string) => `<tr><td align="left" class="text-center">
   ${day}  <div class="second-line">${time}</div>
    </td><td align="left" class="text-left">${place}&nbsp;</td><td align="left" class="text-left">${activity}</td></tr>`;

describe('DDU Express numbers', () => {
  it('takes 5 to 30 letters and digits with at least one digit, in capitals, and offers no rule', () => {
    expect(normalizeDduExpressNumber(' 9999 9925 ')).toBe(NUMBER);
    expect(normalizeDduExpressNumber('ab12345')).toBe('AB12345');
    for (const other of ['', '1234', 'ABCDEFG', `${NUMBER},${UNKNOWN}`, '9999/9925', '1'.repeat(31), '1'.repeat(65)]) {
      expect(() => normalizeDduExpressNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ddu-express');
  });
});

describe('DDU Express tracking adapter', () => {
  it('posts the number as the tracking page’s form does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(html(DELIVERED));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]! as [string, RequestInit];
    expect(String(url)).toBe('https://ddu-express.com/track-shipment/');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Origin: 'https://ddu-express.com', Referer: 'https://ddu-express.com/track-shipment/' } });
    expect(String(init.body)).toBe(`trackno=${NUMBER}`);
    expect(carrier(fetcher)).toMatchObject({ id: 'ddu-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the page’s answer for an unknown number as not found', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(html(NOT_FOUND))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps challenges, refusals, redirects and changed pages apart from a missing shipment', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: UNKNOWN }, { budgetMs: 2000 }).catch((error: unknown) => error);
    const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(await answer(() => html(challenge, { status: 403 }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html(challenge))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<h1>403 Forbidden</h1>', { status: 403 }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('', { status: 503 }))).toMatchObject({ kind: 'maintenance' });
    expect(await answer(() => html('', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => html('', { status: 301, headers: { Location: 'https://ddu-express.com/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => html('<h1>Not Found</h1>', { status: 404 }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => html('', { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('<!doctype html><html><body>DDU Express</body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response('{}', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
    // An empty panel or another notice is a changed page, never a missing shipment.
    expect(await answer(() => html(NOT_FOUND.replace(/Invalid airwaybill or booking number/, '')))).toMatchObject({ kind: 'indeterminate' });
    expect(await answer(() => html(NOT_FOUND.replace(/Invalid airwaybill or booking number/, 'Server busy')))).toMatchObject({ kind: 'schema' });
  });
});

describe('DDU Express replies', () => {
  it('reads the synthetic shipment’s scans with their wall clocks and places', () => {
    const result = parseDduExpress(DELIVERED, NUMBER);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment Delivered', last_update: null, last_update_local: '2026-03-20T11:30:00',
      destination_country: 'IN', service_name: 'International Express', weight_kg: 3.5, expected_delivery: null,
    });
    expect(result.events).toEqual([
      { local_time: '2026-03-20T11:30:00', description: 'Shipment Delivered', location: 'Mumbai', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-03-20T08:10:00', description: 'Shipment out for delivery', location: 'Mumbai', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2026-03-17T14:45:00', description: 'Shipment Collected at Despatch Center', location: 'DDU Express', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    // No offset is invented.
    for (const event of result.events!) expect(event.time).toBeUndefined();
  });

  it('takes who received the parcel out of a delivery scan and keeps scans newest first', () => {
    const result = parseDduExpress(withRows([
      row('04 Oct 2025', '03:22 PM', 'DDU Express', 'Shipment Collected at Despatch Center'),
      row('09 Oct 2025', '12:04 AM', 'Mumbai', 'Shipment Delivered Received By JANE PLACEHOLDER'),
      row('09 Oct 2025', '12:04 AM', 'Mumbai', 'Shipment Delivered Received By JANE PLACEHOLDER'),
    ].join('')), NUMBER);
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2025-10-09T00:04:00', 'Shipment Delivered'],
      ['2025-10-04T15:22:00', 'Shipment Collected at Despatch Center'],
    ]);
    expect(result.signed_by).toBe('JANE PLACEHOLDER');
    expect(viewerText(result)).not.toContain('PLACEHOLDER');
  });

  it('keeps an unmapped wording visible without inventing a stage', () => {
    const result = parseDduExpress(withRows(row('05 Oct 2025', '10:00 AM', 'Mumbai', 'Synthetic hold at the counter')), NUMBER);
    expect(result.events![0]).toMatchObject({ description: 'Synthetic hold at the counter' });
    expect(result.events![0]!.stage).toBeUndefined();
  });

  it('accepts only the panel for the number asked', () => {
    expect(() => parseDduExpress(DELIVERED, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDduExpress(DELIVERED.replace(`Tracking Number: ${NUMBER}`, 'Tracking Number:'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the page’s answer for an unknown number as not found', () => {
    expect(() => parseDduExpress(NOT_FOUND, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('keeps a shipment without scans, bad times and broken rows apart from a missing one', () => {
    expect(() => parseDduExpress(withRows(''), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    expect(() => parseDduExpress(withRows(row('31 Sep 2025', '10:00 AM', 'Mumbai', 'Shipment out for delivery')), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDduExpress(withRows(row('04 Oct 2025', '13:00 PM', 'Mumbai', 'Shipment out for delivery')), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDduExpress(withRows('<tr><td>04 Oct 2025</td></tr>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('maps every recorded wording', () => {
    for (const entry of statuses.entries) {
      const result = parseDduExpress(withRows(row('05 Oct 2025', '10:00 AM', 'Mumbai', entry.wording)), NUMBER);
      expect(result.events![0], entry.wording).toMatchObject({ stage: entry.stage, stage_source: 'carrier_map' });
    }
  });
});
