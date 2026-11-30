import { describe, expect, it } from 'vitest';
import { BestCourierRoTracker } from './adapter.js';

const positive = process.env.BEST_COURIER_RO_TRACKING_NUMBER;
const unknown = process.env.BEST_COURIER_RO_UNKNOWN_NUMBER;

describe('Best Courier live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new BestCourierRoTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown AWB as not found', async () => {
    await expect(new BestCourierRoTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
