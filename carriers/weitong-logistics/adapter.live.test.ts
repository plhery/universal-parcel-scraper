import { describe, expect, it } from 'vitest';
import { WeitongLogisticsTracker } from './adapter.js';

describe('Weitong Logistics live retrieval', () => {
  it.skipIf(!process.env.WEITONG_LOGISTICS_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new WeitongLogisticsTracker().fetch(process.env.WEITONG_LOGISTICS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.WEITONG_LOGISTICS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new WeitongLogisticsTracker().fetch(process.env.WEITONG_LOGISTICS_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
