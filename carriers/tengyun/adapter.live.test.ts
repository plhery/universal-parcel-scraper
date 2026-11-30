import { describe, expect, it } from 'vitest';
import { TengyunTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and an unused number in Tengyun's layout.
const NUMBER = process.env.TENGYUN_TRACKING_NUMBER ?? 'XCTY0000041427';
const UNKNOWN = process.env.TENGYUN_UNKNOWN_NUMBER ?? 'XCTY0000000000';

describe('Tengyun International live retrieval', () => {
  it('retrieves the waybill history', async () => {
    const result = await new TengyunTracker().fetch(NUMBER);
    expect(result.events!.length).toBeGreaterThan(0);
    // The line's rows read on the tracker's Beijing clock, none still ahead of the lookup; FedEx's keep their wall clocks.
    expect(result.events!.every((event) => event.description && (event.time ? Date.parse(event.time) <= Date.now() : event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(new TengyunTracker().fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
