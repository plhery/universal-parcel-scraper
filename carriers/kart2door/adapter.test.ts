import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import numbers from '../deliverdirect/numbers.json' with { type: 'json' };
import { statusMap as platformMap } from '../deliverdirect/status.js';
import { adapter } from './adapter.js';
import { normalizeKart2DoorNumber, parseKart2Door } from './parser.js';
import { statusMap } from './status.js';

// DeliverDirect's public sample, which Kart2Door's page answers too, as the page labels it; an
// invented waybill of a prefix no firm is known to own, put in its place; and an unknown one.
const SAMPLE = numbers.records[0]!.number;
const SAMPLE_LABEL = `${SAMPLE.slice(0, 3)}-${SAMPLE.slice(3)}`;
const OWN = 'ZZZ31415926';
const UNKNOWN = 'ZZZ00000000';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const own = () => page('delivered').replaceAll(SAMPLE_LABEL, 'ZZZ-31415926').replaceAll(SAMPLE.slice(3), '31415926');
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Kart2Door tracking', () => {
  it('opens its own tracking page for the waybill and reads the list, which has no table', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(own()));
    const result = await carrier(fetcher).track({ number: 'zzz-31415926' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://www.kart2door.com/EcomTracking?axb=${OWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'DDL', last_update_local: '2025-03-12T14:31:00' });
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered']);
    expect(result.events!.map((event) => event.provider_code ?? null)).toEqual(['DDL', null, null, null, null, null, null]);
    expect(result.events!.every((event) => event.location === undefined && event.time === undefined)).toBe(true);
    expect(carrier(fetcher)).toMatchObject({ id: 'kart2door', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it("refuses DeliverDirect's XDL waybills before any request, as Kart2Door's own form sends them to Delta's tracker", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: SAMPLE_LABEL })).rejects.toMatchObject({ kind: 'invalid_input', reason: 'other_carrier' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => normalizeKart2DoorNumber(SAMPLE)).toThrow(expect.objectContaining({ reason: 'other_carrier' }));
    // The page itself answers the sample, as every host of the platform does.
    expect(parseKart2Door(page('delivered'), SAMPLE)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads its notice as not found, and a page about another waybill as no answer', () => {
    expect(() => parseKart2Door(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseKart2Door(own(), 'ZZZ27182818')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const blank = page('not-found').replace(/Please review the Air Waybill or Order Number you have entered\./, 'Please Enter your Air Waybill or Order Number');
    expect(() => parseKart2Door(blank, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it("shares DeliverDirect's status map, reads its links and offers no number rule", () => {
    expect(statusMap).toBe(platformMap);
    expect(statusMapAnswer({ carrier: 'kart2door', providerCode: null, description: 'The shipment is on its way to the recipient' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(() => normalizeKart2DoorNumber('K2D123')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    for (const url of [`https://www.kart2door.com/EcomTracking?axb=${OWN}`, `https://kart2door.com/ecomtracking?awbNumber=${OWN}`]) {
      expect(parseTrackingInput(url), url).toMatchObject({ trackingNumber: OWN, carrier: 'kart2door', source: 'link' });
    }
    expect(parseTrackingInput(`https://www.kart2door.com/tracking?axb=${OWN}`)).not.toMatchObject({ carrier: 'kart2door' });
    expect(detectCarrierMatch(OWN).candidates ?? []).not.toContain('kart2door');
    expect(recognitionCandidates(OWN).map((candidate) => candidate.carrier)).not.toContain('kart2door');
  });
});
