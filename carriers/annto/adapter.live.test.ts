import { afterAll, describe, expect, it } from 'vitest';
import { AnntoTracker } from './adapter.js';

const tracker = new AnntoTracker();
afterAll(() => tracker.close());

describe('ANNTO live retrieval', () => {
  it.skipIf(!process.env.ANNTO_TRACKING_NUMBER)('reads the waybill\'s rows', async () => {
    const result = await tracker.fetch(process.env.ANNTO_TRACKING_NUMBER!, { budgetMs: 25_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 40_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ANNTO_UNKNOWN_NUMBER ?? 'AN1000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 25_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});
