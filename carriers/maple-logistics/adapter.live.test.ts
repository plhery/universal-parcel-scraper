import { describe, expect, it } from 'vitest';
import { MapleTracker } from './adapter.js';

describe('Maple Logistics live retrieval', () => {
  it.skipIf(!process.env.MAPLE_LOGISTICS_TRACKING_NUMBER)('retrieves the parcel’s steps', async () => {
    const result = await new MapleTracker().fetch(process.env.MAPLE_LOGISTICS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every step is an instant.
    expect(result.events!.every((event) => event.description && event.time?.endsWith('Z') && !event.local_time)).toBe(true);
  }, 30_000);
});
