import { describe, expect, it } from 'vitest';
import { GoRushTracker } from './adapter.js';

const tracker = new GoRushTracker();

describe('Go Rush live retrieval', () => {
  it.skipIf(!process.env.GO_RUSH_TRACKING_NUMBER)('reads the tracking number\'s rows', async () => {
    const result = await tracker.fetch(process.env.GO_RUSH_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.GO_RUSH_UNKNOWN_NUMBER ?? 'GR100000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
