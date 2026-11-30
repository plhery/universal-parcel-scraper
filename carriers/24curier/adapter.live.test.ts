import { describe, expect, it } from 'vitest';
import { TwentyFourCurierTracker } from './adapter.js';

const positive = process.env.TWENTYFOUR_CURIER_TRACKING_NUMBER;
const unknown = process.env.TWENTYFOUR_CURIER_UNKNOWN_NUMBER;

describe('24Curier live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new TwentyFourCurierTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown AWB as not found', async () => {
    await expect(new TwentyFourCurierTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
