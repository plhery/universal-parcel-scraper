import { describe, expect, it } from 'vitest';
import { YihangTracker } from './adapter.js';

const tracker = new YihangTracker();

describe('Yihang International Logistics live retrieval', () => {
  it.skipIf(!process.env.YIHANG_INTERNATIONAL_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.YIHANG_INTERNATIONAL_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 40_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.YIHANG_INTERNATIONAL_UNKNOWN_NUMBER ?? 'YH1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});
