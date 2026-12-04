import { describe, expect, it } from 'vitest';
import { MakesendTracker } from './adapter.js';

const tracker = new MakesendTracker();

describe('MAKESEND live retrieval', () => {
  it.skipIf(!process.env.MAKESEND_TRACKING_NUMBER)('reads the parcel’s steps', async () => {
    const result = await tracker.fetch(process.env.MAKESEND_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.local_time || event.time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.MAKESEND_UNKNOWN_NUMBER ?? 'MS0000000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
