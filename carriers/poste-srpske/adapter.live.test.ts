import { describe, expect, it } from 'vitest';
import { PosteSrpskeTracker } from './adapter.js';

const tracker = new PosteSrpskeTracker();

describe('Pošte Srpske live retrieval', () => {
  it.skipIf(!process.env.POSTE_SRPSKE_TRACKING_NUMBER)('reads the item’s rows', async () => {
    const result = await tracker.fetch(process.env.POSTE_SRPSKE_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.POSTE_SRPSKE_UNKNOWN_NUMBER ?? 'RR000000005BA';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
