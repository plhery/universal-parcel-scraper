import { describe, expect, it } from 'vitest';
import { FrejaTracker } from './adapter.js';

const tracker = new FrejaTracker();

describe('FREJA live retrieval', () => {
  it.skipIf(!process.env.FREJA_TRACKING_NUMBER)('reads the consignment’s rows', async () => {
    const result = await tracker.fetch(process.env.FREJA_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && event.provider_code)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.FREJA_UNKNOWN_NUMBER ?? '373500009876543217';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
