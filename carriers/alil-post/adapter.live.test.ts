import { describe, expect, it } from 'vitest';
import { AlilPostTracker } from './adapter.js';

const tracker = new AlilPostTracker();

describe('Alil Post live retrieval', () => {
  it.skipIf(!process.env.ALIL_POST_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.ALIL_POST_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ALIL_POST_UNKNOWN_NUMBER ?? 'AP8305917264';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
