import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import numbers from '../deliverdirect/numbers.json' with { type: 'json' };
import { parseDeliverDirect } from '../deliverdirect/parser.js';
import { statusMap as platformMap } from '../deliverdirect/status.js';
import { adapter } from './adapter.js';
import { normalizeDeliverENumber, parseDeliverE } from './parser.js';
import { statusMap } from './status.js';

// DeliverDirect's public sample, which deliver-e's page answers too, as the page labels it; an
// invented waybill of a prefix no firm is known to own, put in its place; and an unknown one.
const SAMPLE = numbers.records[0]!.number;
const SAMPLE_LABEL = `${SAMPLE.slice(0, 3)}-${SAMPLE.slice(3)}`;
const OWN = 'ZZZ31415926';
const UNKNOWN = 'ZZZ00000000';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const own = () => page('delivered').replaceAll(SAMPLE_LABEL, 'ZZZ-31415926').replaceAll(SAMPLE.slice(3), '31415926');
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('deliver-e tracking', () => {
  it('opens its own tracking page at the path it answers on, and reads its month-first table', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(own()));
    const result = await carrier(fetcher).track({ number: OWN });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.deliver-e.com/ecomtracking?axb=${OWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    // The same shipment on DeliverDirect's page, whose table writes the day first.
    const deliverDirect = readFileSync(new URL('../deliverdirect/fixtures/delivered.html', import.meta.url), 'utf8');
    expect(result.events).toEqual(parseDeliverDirect(deliverDirect, SAMPLE).events);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'DDL', last_update_local: '2025-03-12T14:31:00' });
    expect(carrier(fetcher)).toMatchObject({ id: 'deliver-e', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it("refuses DeliverDirect's XDL waybills before any request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'invalid_input', reason: 'other_carrier' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => normalizeDeliverENumber(SAMPLE_LABEL)).toThrow(expect.objectContaining({ reason: 'other_carrier' }));
  });

  it('reads its notice as not found, and only that notice', () => {
    expect(() => parseDeliverE(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDeliverE(page('not-found').replace('No tracking records', 'Something went wrong'), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDeliverE(own(), 'ZZZ27182818')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it("shares DeliverDirect's status map, reads its links and offers no number rule", () => {
    expect(statusMap).toBe(platformMap);
    for (const url of [`https://www.deliver-e.com/EcomTracking?axb=${OWN}`, `https://deliver-e.com/ecomtracking?awbNumber=${OWN}&SelectedAwbNumber=''&culture=en`]) {
      expect(parseTrackingInput(url), url).toMatchObject({ trackingNumber: OWN, carrier: 'deliver-e', source: 'link' });
    }
    expect(parseTrackingInput('https://www.deliver-e.com/ecomtracking?awbPrefix=125&awbNumber=31415926')).not.toMatchObject({ carrier: 'deliver-e' });
    expect(detectCarrierMatch(OWN).candidates ?? []).not.toContain('deliver-e');
    expect(recognitionCandidates(OWN).map((candidate) => candidate.carrier)).not.toContain('deliver-e');
  });
});
