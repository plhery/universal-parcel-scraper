import { describe, expect, it } from 'vitest';
import { JanaPostTracker } from './adapter.js';

const tracker = new JanaPostTracker();

describe('Jańa Post live retrieval', () => {
  it.skipIf(!process.env.JANA_POST_TRACKING_NUMBER)('reads the order\'s history', async () => {
    const result = await tracker.fetch(process.env.JANA_POST_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown code as not found', async () => {
    const unknown = process.env.JANA_POST_UNKNOWN_NUMBER ?? 'ZZ0000000000ZZ';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
