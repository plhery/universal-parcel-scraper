import { describe, expect, it } from 'vitest';
import { YesSpeedTracker } from './adapter.js';

describe('Yes-speed live retrieval', () => {
  it.skipIf(!process.env.YES_SPEED_TRACKING_NUMBER)('retrieves the shipment’s history', async () => {
    const result = await new YesSpeedTracker().fetch(process.env.YES_SPEED_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.YES_SPEED_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new YesSpeedTracker().fetch(process.env.YES_SPEED_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
