import { describe, expect, it } from 'vitest';
import { ScsExpressTracker } from './adapter.js';

describe('SCS Express live retrieval', () => {
  it.skipIf(!process.env.SCS_EXPRESS_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new ScsExpressTracker().fetch(process.env.SCS_EXPRESS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps its wall clock, or the instant its offset states.
    expect(result.events!.every((event) => event.description && (event.local_time || event.time))).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.SCS_EXPRESS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new ScsExpressTracker().fetch(process.env.SCS_EXPRESS_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
