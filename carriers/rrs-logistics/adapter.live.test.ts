import { afterAll, describe, expect, it } from 'vitest';
import { RrsLogisticsTracker } from './adapter.js';

const tracker = new RrsLogisticsTracker();
afterAll(() => tracker.close());

describe('RRS Logistics live retrieval', () => {
  it.skipIf(!process.env.RRS_LOGISTICS_TRACKING_NUMBER)('reads the picture code and the order\'s rows', async () => {
    const result = await tracker.fetch(process.env.RRS_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 40_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 60_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.RRS_LOGISTICS_UNKNOWN_NUMBER ?? 'ZZ0000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 40_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
