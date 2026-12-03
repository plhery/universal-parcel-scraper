import { describe, expect, it } from 'vitest';
import { MacauPostTracker } from './adapter.js';

const tracker = new MacauPostTracker();

describe('Macao Post live retrieval', () => {
  it.skipIf(!process.env.MACAU_POST_TRACKING_NUMBER)('reads the item’s rows', async () => {
    const result = await tracker.fetch(process.env.MACAU_POST_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.MACAU_POST_UNKNOWN_NUMBER ?? 'RR123456785MO';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
