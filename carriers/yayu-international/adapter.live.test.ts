import { describe, expect, it } from 'vitest';
import { YayuTracker } from './adapter.js';

const tracker = new YayuTracker();

describe('Yayu International live retrieval', () => {
  it.skipIf(!process.env.YAYU_INTERNATIONAL_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.YAYU_INTERNATIONAL_TRACKING_NUMBER!, { budgetMs: 40_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 50_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.YAYU_INTERNATIONAL_UNKNOWN_NUMBER ?? 'YY1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 40_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 50_000);
});
