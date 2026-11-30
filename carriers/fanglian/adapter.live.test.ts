import { describe, expect, it } from 'vitest';
import { FanglianTracker } from './adapter.js';

describe('Fanglian International Logistics live retrieval', () => {
  it.skipIf(!process.env.FANGLIAN_TRACKING_NUMBER)('retrieves the waybill history', async () => {
    const result = await new FanglianTracker().fetch(process.env.FANGLIAN_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);
  it.skipIf(!process.env.FANGLIAN_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new FanglianTracker().fetch(process.env.FANGLIAN_UNKNOWN_NUMBER!, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
