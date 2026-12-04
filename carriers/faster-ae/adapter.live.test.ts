import { describe, expect, it } from 'vitest';
import { FasterTracker } from './adapter.js';

const tracker = new FasterTracker();

describe('Faster Express live retrieval', () => {
  // The sample the tracking page offers answers with demo rows when no parcel is set.
  it('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.FASTER_AE_TRACKING_NUMBER ?? 'FST20268888001', { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.FASTER_AE_UNKNOWN_NUMBER ?? 'FST20261234567';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
