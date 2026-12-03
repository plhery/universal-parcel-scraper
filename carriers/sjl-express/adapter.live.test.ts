import { describe, expect, it } from 'vitest';
import { SjlExpressTracker } from './adapter.js';

const tracker = new SjlExpressTracker();

describe('SJL Express live retrieval', () => {
  it.skipIf(!process.env.SJL_EXPRESS_TRACKING_NUMBER)('reads the picture code and the rows of the parcel', async () => {
    const result = await tracker.fetch(process.env.SJL_EXPRESS_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SJL_EXPRESS_UNKNOWN_NUMBER ?? 'SJL123456789';
    await expect(tracker.fetch(unknown, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
