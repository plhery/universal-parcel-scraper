import { describe, expect, it } from 'vitest';
import { HuanyueTracker } from './adapter.js';

describe('Huanyue live retrieval', () => {
  it.skipIf(!process.env.HUANYUE_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new HuanyueTracker().fetch(process.env.HUANYUE_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.HUANYUE_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new HuanyueTracker().fetch(process.env.HUANYUE_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
