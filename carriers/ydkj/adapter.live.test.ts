import { describe, expect, it } from 'vitest';
import { YdkjTracker } from './adapter.js';

describe('YDKJ live retrieval', () => {
  it.skipIf(!process.env.YDKJ_TRACKING_NUMBER)('retrieves the box’s history', async () => {
    const result = await new YdkjTracker().fetch(process.env.YDKJ_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.YDKJ_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new YdkjTracker().fetch(process.env.YDKJ_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
