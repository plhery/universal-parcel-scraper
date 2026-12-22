import { describe, expect, it } from 'vitest';
import { ChuanshanjiaTracker } from './adapter.js';

describe('Chuanshanjia live retrieval', () => {
  it.skipIf(!process.env.CHUANSHANJIA_TRACKING_NUMBER)('retrieves the history of the requested parcel', async () => {
    const result = await new ChuanshanjiaTracker().fetch(process.env.CHUANSHANJIA_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row is on Beijing time.
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(String(event.time)))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.CHUANSHANJIA_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new ChuanshanjiaTracker().fetch(process.env.CHUANSHANJIA_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
