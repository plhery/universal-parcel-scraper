import { describe, expect, it } from 'vitest';
import { RongdingTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and a number in Rongding's
// layout whose serial sits far below the range in use.
const NUMBER = process.env.RONGDING_TRACKING_NUMBER ?? 'RD1025243519HM';
const UNKNOWN = process.env.RONGDING_UNKNOWN_NUMBER ?? 'RD0000000000HM';

describe('Rongding Supply Chain live retrieval', () => {
  it('retrieves the waybill history', async () => {
    const result = await new RongdingTracker().fetch(NUMBER);
    expect(result.events!.length).toBeGreaterThan(0);
    // A scan has its instant when its row states an offset, else its wall clock; none is still ahead of the lookup.
    expect(result.events!.every((event) => event.description
      && (event.time ? Date.parse(event.time) <= Date.now() : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time))))).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    // The tenant is often too busy to look; a pause leaves the retries for the lookup itself.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await expect(new RongdingTracker().fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
