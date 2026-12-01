import { describe, expect, it } from 'vitest';
import { HongguangSupplyChainTracker } from './adapter.js';

describe('Hongguang Supply Chain live retrieval', () => {
  it.skipIf(!process.env.HONGGUANG_SUPPLY_CHAIN_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new HongguangSupplyChainTracker().fetch(process.env.HONGGUANG_SUPPLY_CHAIN_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.HONGGUANG_SUPPLY_CHAIN_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new HongguangSupplyChainTracker().fetch(process.env.HONGGUANG_SUPPLY_CHAIN_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
