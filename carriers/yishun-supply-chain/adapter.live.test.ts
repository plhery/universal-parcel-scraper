import { describe, expect, it } from 'vitest';
import { YishunTracker } from './adapter.js';

const tracker = new YishunTracker();

describe('Yishun Supply Chain live retrieval', () => {
  it.skipIf(!process.env.YISHUN_SUPPLY_CHAIN_TRACKING_NUMBER)('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(process.env.YISHUN_SUPPLY_CHAIN_TRACKING_NUMBER!, { budgetMs: 25_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 35_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.YISHUN_SUPPLY_CHAIN_UNKNOWN_NUMBER ?? 'ES1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 25_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 35_000);
});
