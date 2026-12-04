import { describe, expect, it } from 'vitest';
import { MylineTracker } from './adapter.js';

const tracker = new MylineTracker();

describe('Myline live retrieval', () => {
  it.skipIf(!process.env.MYLINE_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.MYLINE_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as inconclusive, as the service echoes it bare', async () => {
    const unknown = process.env.MYLINE_UNKNOWN_NUMBER ?? 'ML1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 30_000);
});
