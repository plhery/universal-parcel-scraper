import { afterAll, describe, expect, it } from 'vitest';
import { ChinaRailwayExpressTracker } from './adapter.js';

const tracker = new ChinaRailwayExpressTracker();
afterAll(() => tracker.close());

describe('China Railway Express live retrieval', () => {
  it.skipIf(!process.env.CHINA_RAILWAY_EXPRESS_TRACKING_NUMBER)('reads the picture code and the waybill\'s rows', async () => {
    const result = await tracker.fetch(process.env.CHINA_RAILWAY_EXPRESS_TRACKING_NUMBER!, { budgetMs: 40_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 60_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.CHINA_RAILWAY_EXPRESS_UNKNOWN_NUMBER ?? 'K1000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 40_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
