import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';

const track = (number: string) => createTracker({ providers: [], trawlUrl: process.env.FLARESOLVERR_URL }).track({ number, carrier: 'ocasa' });

describe.skipIf(!process.env.FLARESOLVERR_URL)('OCASA live retrieval', () => {
  it('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await track(process.env.OCASA_TRACKING_NUMBER ?? '26479735260');
    expect(answer).toMatchObject({ carrier: 'ocasa', source: 'ocasa', attempts: [{ source: 'ocasa', kind: 'ok' }] });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every event keeps its wall clock, without an offset, and no place.
    expect(answer.result.events.every((event) => event.description && event.provider_code && !event.time && event.location === undefined
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
  }, 90_000);

  it('reads an empty reply for an unknown number as not found', async () => {
    await expect(track(process.env.OCASA_UNKNOWN_NUMBER ?? 'ECO0000000000')).rejects.toMatchObject({ kind: 'not_found' });
  }, 90_000);
});
