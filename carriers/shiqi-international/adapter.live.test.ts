import { describe, expect, it } from 'vitest';
import { ShiqiInternationalTracker } from './adapter.js';

describe('Shi Qi International live retrieval', () => {
  it.skipIf(!process.env.SHIQI_INTERNATIONAL_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new ShiqiInternationalTracker().fetch(process.env.SHIQI_INTERNATIONAL_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.SHIQI_INTERNATIONAL_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new ShiqiInternationalTracker().fetch(process.env.SHIQI_INTERNATIONAL_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
