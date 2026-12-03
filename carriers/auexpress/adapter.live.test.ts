import { describe, expect, it } from 'vitest';
import { AuExpressTracker } from './adapter.js';

const tracker = new AuExpressTracker();

describe('AuExpress live retrieval', () => {
  it.skipIf(!process.env.AUEXPRESS_TRACKING_NUMBER)('reads the shipment’s rows', async () => {
    const result = await tracker.fetch(process.env.AUEXPRESS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.AUEXPRESS_UNKNOWN_NUMBER ?? 'ZH00000000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);

  it('reads an unknown number of another layout as not found', async () => {
    await expect(tracker.fetch('AE1000000001', { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
