import { describe, expect, it } from 'vitest';
import { SolitairTracker } from './adapter.js';

const tracker = new SolitairTracker();

describe('SolitAir live retrieval', () => {
  it.skipIf(!process.env.SOLITAIR_TRACKING_NUMBER)('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(process.env.SOLITAIR_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    const unknown = process.env.SOLITAIR_UNKNOWN_NUMBER ?? '123-12345675';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
