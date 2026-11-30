import { describe, expect, it } from 'vitest';
import { YuanzkTracker } from './adapter.js';

describe('Yuanzk live retrieval', () => {
  it.skipIf(!process.env.YUANZK_TRACKING_NUMBER)('retrieves the history of the requested parcel', async () => {
    const result = await new YuanzkTracker().fetch(process.env.YUANZK_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock.
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.YUANZK_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new YuanzkTracker().fetch(process.env.YUANZK_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
