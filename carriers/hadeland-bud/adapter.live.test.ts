import { describe, expect, it } from 'vitest';
import { HadelandBudTracker } from './adapter.js';

const positive = process.env.HADELAND_BUD_TRACKING_NUMBER;
const unknown = process.env.HADELAND_BUD_UNKNOWN_NUMBER;

describe('Hadeland Bud live retrieval', () => {
  it.skipIf(!positive)('reads the tracking log on wall clocks', async () => {
    const result = await new HadelandBudTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown number as not found', async () => {
    await expect(new HadelandBudTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
