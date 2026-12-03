import { describe, expect, it } from 'vitest';
import { ShipwaysTracker } from './adapter.js';

const tracker = new ShipwaysTracker();

describe('ShipWays live retrieval', () => {
  it.skipIf(!process.env.SHIPWAYS_TRACKING_NUMBER)('reads the shipment\'s scans', async () => {
    const result = await tracker.fetch(process.env.SHIPWAYS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SHIPWAYS_UNKNOWN_NUMBER ?? 'SW1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
