import { describe, expect, it } from 'vitest';
import { SenpexTracker } from './adapter.js';

const tracker = new SenpexTracker();

describe('Senpex live retrieval', () => {
  it.skipIf(!process.env.SENPEX_TRACKING_NUMBER)('reads the order’s status', async () => {
    const result = await tracker.fetch(process.env.SENPEX_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.last_status_text).toBeTruthy();
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown id as not found', async () => {
    const unknown = process.env.SENPEX_UNKNOWN_NUMBER ?? 'ZZ0000000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
