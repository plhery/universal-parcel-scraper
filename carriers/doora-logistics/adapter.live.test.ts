import { describe, expect, it } from 'vitest';
import { DooraTracker } from './adapter.js';

const tracker = new DooraTracker();

describe('Doora Logistics live retrieval', () => {
  it.skipIf(!process.env.DOORA_LOGISTICS_TRACKING_NUMBER)('reads the parcel’s scans', async () => {
    const result = await tracker.fetch(process.env.DOORA_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.DOORA_LOGISTICS_UNKNOWN_NUMBER ?? 'DR1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
