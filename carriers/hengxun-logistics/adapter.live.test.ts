import { describe, expect, it } from 'vitest';
import { HengxunTracker } from './adapter.js';

const tracker = new HengxunTracker();

describe('Hengxun Logistics live retrieval', () => {
  it.skipIf(!process.env.HENGXUN_LOGISTICS_TRACKING_NUMBER)('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(process.env.HENGXUN_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.HENGXUN_LOGISTICS_UNKNOWN_NUMBER ?? 'HX1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
