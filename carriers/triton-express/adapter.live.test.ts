import { describe, expect, it } from 'vitest';
import { TritonExpressTracker } from './adapter.js';

describe('Triton Express live retrieval', () => {
  it.skipIf(!process.env.TRITON_EXPRESS_TRACKING_NUMBER)('retrieves the waybill’s scans', async () => {
    const result = await new TritonExpressTracker().fetch(process.env.TRITON_EXPRESS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan has an instant on South Africa's clock.
    expect(result.events!.every((event) => event.description && event.time?.endsWith('+02:00') && !event.local_time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.TRITON_EXPRESS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new TritonExpressTracker().fetch(process.env.TRITON_EXPRESS_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
