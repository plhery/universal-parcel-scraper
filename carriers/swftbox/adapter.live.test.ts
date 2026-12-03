import { describe, expect, it } from 'vitest';
import { SwftboxTracker } from './adapter.js';

const tracker = new SwftboxTracker();

describe('swftbox live retrieval', () => {
  it.skipIf(!process.env.SWFTBOX_TRACKING_NUMBER)('reads the order’s rows', async () => {
    const result = await tracker.fetch(process.env.SWFTBOX_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown id as not found', async () => {
    const unknown = process.env.SWFTBOX_UNKNOWN_NUMBER ?? 'QX7K2M9P';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
