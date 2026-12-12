import { describe, expect, it } from 'vitest';
import { HeyCouriersTracker } from './adapter.js';

const tracker = new HeyCouriersTracker();

describe('Hey Couriers live retrieval', () => {
  it.skipIf(!process.env.HEY_COURIERS_TRACKING_NUMBER)('reads the parcel’s statuses', async () => {
    const result = await tracker.fetch(process.env.HEY_COURIERS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(String(event.local_time)))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/customer_address|latitude|longitude/);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.HEY_COURIERS_UNKNOWN_NUMBER ?? 'ZZ00000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
