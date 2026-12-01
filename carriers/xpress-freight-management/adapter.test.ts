import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// Blackhaul's synthetic consignment and a made-up number, on another portal of the same software.
const DELIVERED = 'ZZZ0000001';
const UNKNOWN = 'ZQXTEST0017';
// Blackhaul's pages on Transvirtual's tracker, moved to XFM's portal unless kept.
const page = (name: string, keepPortal = false) => {
  const html = readFileSync(new URL(`../blackhaul/fixtures/${name}`, import.meta.url), 'utf8').replace(/ZQX\d+/g, UNKNOWN);
  return keepPortal ? html : html.replaceAll('654472', '33351');
};
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(body))));

describe('XFM', () => {
  it('claims no shape and reads the number out of a link to its tracker or its own page', () => {
    expect(detectCarrierMatch(DELIVERED).candidates ?? []).not.toContain('xpress-freight-management');
    for (const link of [`https://portal.transvirtual.com/Track/33351/${DELIVERED}`, `https://xfm.com.au/xpress-track/?consignmentNumber=${DELIVERED}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: 'xpress-freight-management' });
    }
  });

  it('asks its own portal for the whole number and reads the history', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(page('synthetic-delivered.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${DELIVERED.toLowerCase()} ` });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(result.events!.length).toBeGreaterThan(1);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect]))
      .toEqual([[`https://portal.transvirtual.com/Track/33351/${DELIVERED}`, 'manual']]);
  });

  it('reads "missing or incorrect" as inconclusive, and a page of another portal as unexpected', async () => {
    await expect(answering(page('not-found.html')).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(answering(page('synthetic-delivered.html', true)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema' });
    await expect(answering(page('not-found.html', true)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.padEnd(31, 'B')]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
