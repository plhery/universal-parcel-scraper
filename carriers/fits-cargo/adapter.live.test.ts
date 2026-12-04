import { describe, expect, it } from 'vitest';
import { FitsCargoTracker } from './adapter.js';

describe('Fits Cargo live retrieval', () => {
  it.skipIf(!process.env.FITS_CARGO_TRACKING_NUMBER)('retrieves the waybill’s history', async () => {
    const result = await new FitsCargoTracker().fetch(process.env.FITS_CARGO_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.FITS_CARGO_UNKNOWN_NUMBER)('reads an unknown waybill as inconclusive, never as not found', async () => {
    await expect(new FitsCargoTracker().fetch(process.env.FITS_CARGO_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'indeterminate' });
  }, 30_000);
});
