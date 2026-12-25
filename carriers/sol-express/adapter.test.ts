import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { SolExpressTracker } from './adapter.js';
import { normalizeSolExpressNumber, parseSolExpress, solExpressPage } from './parser.js';

// The example the tracker's bulk box prints, which it holds, and an invented number it does not.
const SAMPLE = 'ECSE00012345', UNKNOWN = 'ECSE99999998';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html'), missing = fixture('not-found.html');
const reply = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async (url) => {
  const response = new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  Object.defineProperty(response, 'url', { value: String(url) }); return response;
});

describe('Sol Express guest tracking', () => {
  it("reads the sample's statuses newest first at the page's wall clock", () => {
    const result = parseSolExpress(found, SAMPLE);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_update: null,
      last_update_local: '2025-10-27T04:30:00', last_status_text: 'Shipment has arrived at the destination hub',
      expected_delivery_from: '2025-11-03', expected_delivery: '2025-11-12' });
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2025-10-27T04:30:00', 'Shipment has arrived at the destination hub', 'in_transit'],
      ['2025-10-26T21:00:00', 'Shipment is on its way to the destination', 'in_transit'],
      ['2025-10-25T12:00:44', 'In Transit to Destination', 'in_transit'],
      ['2025-10-24T17:57:18', 'Preparing for Shipment', 'accepted'],
      ['2025-10-24T17:54:29', 'Preparing for shipment', 'accepted'],
      ['2025-10-21T08:26:13', 'Packing in Progress', 'accepted'],
      ['2025-10-20T08:29:27', 'Package created (not sent yet)', 'registered'],
    ]);
    expect(result.events!.every(event => !event.time)).toBe(true);
  });

  it('gives the estimate the year nearest the newest status, and none once it is past', () => {
    const written = (range: string, day = '27/10/2025', wording = 'Shipment has arrived at the destination hub') => parseSolExpress(found
      .replace('>November 03 to November 12<', `>${range}<`).replace('27/10/2025', day).replace('Shipment has arrived at the destination hub', wording), SAMPLE);
    expect(written('December 28 to January 06', '27/12/2025')).toMatchObject({ expected_delivery_from: '2025-12-28', expected_delivery: '2026-01-06' });
    expect(written('January 02 to January 06', '27/12/2025')).toMatchObject({ expected_delivery_from: '2026-01-02', expected_delivery: '2026-01-06' });
    for (const result of [written('November 03 to November 12', '13/11/2025'), written('-'), written('November 12'), written('Brumaire 03 to Brumaire 12'),
      written('February 28 to February 31'), written('November 03 to November 12', undefined, 'Delivered')]) {
      expect(result.expected_delivery ?? null).toBeNull();
      expect(result).not.toHaveProperty('expected_delivery_from');
    }
  });

  it('reads "No statuses" as not found, and keeps the whole number', () => {
    expect(() => parseSolExpress(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSolExpress(found, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSolExpress(found.replace(`>${SAMPLE}<`, `>${SAMPLE}9<`), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(normalizeSolExpressNumber(' ecse-00012345 ')).toBe(SAMPLE);
    for (const raw of ['ECSE', 'SOLEXPRESS', `${SAMPLE}/x`, 'E1'.repeat(21)]) {
      expect(() => normalizeSolExpressNumber(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(parseTrackingInput(`https://www.sol-track.com/${SAMPLE}`)).toMatchObject({ trackingNumber: SAMPLE, carrier: 'sol-express' });
  });

  it('does not turn changed HTML or verification into a missing parcel', () => {
    expect(() => parseSolExpress('<title>Just a moment</title>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const html of [found.replace('Tracking Information', 'Tracking'), found.replace('>Statuses<', '>History<'),
      found.replace('27/10/2025', '32/10/2025'), found.replace('Packing in Progress', ''), missing.replace('No statuses', 'Loading')]) {
      expect(() => parseSolExpress(html, html === missing.replace('No statuses', 'Loading') ? UNKNOWN : SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("asks the number's own page once through the supplied transport", async () => {
    const fetcher = reply(found);
    await expect(new SolExpressTracker({ fetcher, userAgent: 'SyntheticHost/1.0' }).fetch(SAMPLE)).resolves.toHaveProperty('current_stage', 'in_transit');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(solExpressPage(SAMPLE));
    expect(solExpressPage(SAMPLE)).toBe('https://www.sol-track.com/ECSE00012345');
    const init = fetcher.mock.calls[0]![1]!;
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(new Headers(init.headers).get('user-agent')).toBe('SyntheticHost/1.0');
    await expect(new SolExpressTracker({ fetcher }).fetch(SAMPLE, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(new SolExpressTracker({ fetcher: reply(missing) }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited']] as const)('preserves HTTP %i as %s', async (status, kind) => {
    const fetcher = reply('', status);
    await expect(new SolExpressTracker({ fetcher }).fetch(SAMPLE)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
