import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierAdapter, carrierDefinition } from '../../core/catalog/index.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { createTracker } from '../../facade/index.js';

const WAYBILL = '800000000002';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('J&T Cargo Philippines catalog and routing', () => {
  it('is its own carrier, read from its tracking links, and no number shape names it', () => {
    expect(carrierAdapter('j-and-t-cargo-ph')).toBe('j-and-t-cargo-ph');
    expect(carrierDefinition('j-and-t-cargo-ph')).toMatchObject({ selectable: true, timezone: 'Asia/Manila', countries: ['PH'] });
    expect(parseTrackingInput(`https://www.jtcargo.ph/networkQuery?waybillNo=${WAYBILL}&type=0`)).toMatchObject({
      carrier: 'j-and-t-cargo-ph', trackingNumber: WAYBILL, confidence: 'high', source: 'link',
    });
    expect(detectCarrierMatch(WAYBILL).candidates ?? []).not.toContain('j-and-t-cargo-ph');
  });

  it('tracks a waybill filed under it with its own adapter, its wall clocks dated on Manila’s', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('delivered.json')));
    const answer = await createTracker({ fetcher, providers: [] }).track({ number: WAYBILL, carrier: 'j-and-t-cargo-ph' });
    expect(answer).toMatchObject({ carrier: 'j-and-t-cargo-ph', source: 'j-and-t-cargo-ph', result: { current_stage: 'delivered' },
      attempts: [{ source: 'j-and-t-cargo-ph', kind: 'ok' }] });
    expect(answer.result.events.every(event => event.local_time && event.instant && event.time_zone_basis)).toBe(true);
    expect(answer.result.events.at(-1)).toMatchObject({ local_time: '2026-01-01T09:00:00', instant: '2026-01-01T09:00:00+08:00', time_zone: 'Asia/Manila' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
