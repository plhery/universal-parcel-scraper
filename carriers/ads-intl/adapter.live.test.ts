import { describe, expect, it } from 'vitest';
import { AdsTracker } from './adapter.js';

const tracker = new AdsTracker();

describe('ADS International live retrieval', () => {
  it.skipIf(!process.env.ADS_INTL_TRACKING_NUMBER)('reads the shipment\'s history', async () => {
    const result = await tracker.fetch(process.env.ADS_INTL_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    const unknown = process.env.ADS_INTL_UNKNOWN_NUMBER ?? 'ZZ0000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
