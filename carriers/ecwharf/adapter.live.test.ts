import { describe, expect, it } from 'vitest';
import { EcwharfTracker } from './adapter.js';

describe('ECWHARF live retrieval', () => {
  it.skipIf(!process.env.ECWHARF_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new EcwharfTracker().fetch(process.env.ECWHARF_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.ECWHARF_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new EcwharfTracker().fetch(process.env.ECWHARF_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
