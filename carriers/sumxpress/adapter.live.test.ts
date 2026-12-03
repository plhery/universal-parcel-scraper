import { describe, expect, it } from 'vitest';
import { SumxpressTracker } from './adapter.js';

describe('Sumxpress live retrieval', () => {
  it.skipIf(!process.env.SUMXPRESS_TRACKING_NUMBER)('retrieves the order history', async () => {
    const result = await new SumxpressTracker().fetch(process.env.SUMXPRESS_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.SUMXPRESS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new SumxpressTracker().fetch(process.env.SUMXPRESS_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
