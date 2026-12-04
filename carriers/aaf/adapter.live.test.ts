import { describe, expect, it } from 'vitest';
import { AafTracker } from './adapter.js';

describe('AAF live retrieval', () => {
  it.skipIf(!process.env.AAF_TRACKING_NUMBER)('retrieves the order’s history', async () => {
    const result = await new AafTracker().fetch(process.env.AAF_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.AAF_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new AafTracker().fetch(process.env.AAF_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
