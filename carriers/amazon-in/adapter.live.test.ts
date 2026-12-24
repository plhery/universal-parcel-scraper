import { describe, expect, it } from 'vitest';
import { AmazonIndiaTracker } from './adapter.js';

describe('Amazon India live tracking', () => {
  it.skipIf(!process.env.AMAZON_INDIA_TRACKING_NUMBER)('returns the history of the requested parcel', async () => {
    const result = await new AmazonIndiaTracker().fetch(process.env.AMAZON_INDIA_TRACKING_NUMBER!);
    expect(result.timezone).toBe('Asia/Kolkata');
    expect(result.events?.length).toBeGreaterThan(0);
  });

  it.skipIf(!process.env.AMAZON_INDIA_UNKNOWN_NUMBER)('reads a number the tracker does not hold as not found', async () => {
    await expect(new AmazonIndiaTracker().fetch(process.env.AMAZON_INDIA_UNKNOWN_NUMBER!))
      .rejects.toMatchObject({ kind: 'not_found', provider: 'Amazon India', reason: 'shipment_not_found' });
  });
});
