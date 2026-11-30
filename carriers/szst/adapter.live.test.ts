import { describe, expect, it } from 'vitest';
import { SzstTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and an unused number in SZST's layout.
const NUMBER = process.env.SZST_TRACKING_NUMBER ?? 'SZST0000058285CN';
const UNKNOWN = process.env.SZST_UNKNOWN_NUMBER ?? 'SZST0000000000CN';

describe('SZST live retrieval', () => {
  it('retrieves the waybill history', async () => {
    const result = await new SzstTracker().fetch(NUMBER);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row reads on the tracker's Beijing clock, none still ahead of the lookup.
    expect(result.events!.every((event) => event.description && event.time && Date.parse(event.time) <= Date.now())).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(new SzstTracker().fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
