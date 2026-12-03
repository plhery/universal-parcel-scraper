import { describe, expect, it } from 'vitest';
import { YxlTracker } from './adapter.js';

describe('YXL Logistics live retrieval', () => {
  it.skipIf(!process.env.YUEXI_LOGISTICS_TRACKING_NUMBER)('retrieves the shipment history', async () => {
    const result = await new YxlTracker().fetch(process.env.YUEXI_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.YUEXI_LOGISTICS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new YxlTracker().fetch(process.env.YUEXI_LOGISTICS_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
