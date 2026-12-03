import { describe, expect, it } from 'vitest';
import { KhazenlyTracker } from './adapter.js';

const tracker = new KhazenlyTracker();

describe('Khazenly live retrieval', () => {
  it.skipIf(!process.env.KHAZENLY_TRACKING_NUMBER)('reads the order’s rows', async () => {
    const result = await tracker.fetch(process.env.KHAZENLY_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.KHAZENLY_UNKNOWN_NUMBER ?? 'KH-HBA-00000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
