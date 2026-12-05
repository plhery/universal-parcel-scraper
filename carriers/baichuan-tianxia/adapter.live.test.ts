import { describe, expect, it } from 'vitest';
import { BctxTracker } from './adapter.js';

describe('BCTX live retrieval', () => {
  it.skipIf(!process.env.BAICHUAN_TIANXIA_TRACKING_NUMBER)('retrieves the order’s history', async () => {
    const result = await new BctxTracker().fetch(process.env.BAICHUAN_TIANXIA_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.BAICHUAN_TIANXIA_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new BctxTracker().fetch(process.env.BAICHUAN_TIANXIA_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
