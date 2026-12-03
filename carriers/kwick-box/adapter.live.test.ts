import { describe, expect, it } from 'vitest';
import { KwickBoxTracker } from './adapter.js';

const tracker = new KwickBoxTracker();

describe('KwickBox live retrieval', () => {
  it.skipIf(!process.env.KWICK_BOX_TRACKING_NUMBER)('reads the shipment’s rows', async () => {
    const result = await tracker.fetch(process.env.KWICK_BOX_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.local_time || event.time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.KWICK_BOX_UNKNOWN_NUMBER ?? '100000000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
