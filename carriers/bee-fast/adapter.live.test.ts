import { describe, expect, it } from 'vitest';
import { BeeFastTracker } from './adapter.js';

const tracker = new BeeFastTracker();

describe('BeeFast live retrieval', () => {
  it.skipIf(!process.env.BEE_FAST_TRACKING_NUMBER)('reads the consignment’s rows', async () => {
    const result = await tracker.fetch(process.env.BEE_FAST_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.local_time || event.time))).toBe(true);
  }, 30_000);

  it('reads an unknown reference as not found', async () => {
    const unknown = process.env.BEE_FAST_UNKNOWN_NUMBER ?? 'BF123456';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
