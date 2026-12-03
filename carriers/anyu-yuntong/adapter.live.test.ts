import { describe, expect, it } from 'vitest';
import { AnyuYuntongTracker } from './adapter.js';

const tracker = new AnyuYuntongTracker();

describe('Anyu Yuntong International Logistics live retrieval', () => {
  it.skipIf(!process.env.ANYU_YUNTONG_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.ANYU_YUNTONG_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 40_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ANYU_YUNTONG_UNKNOWN_NUMBER ?? 'AY1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});
