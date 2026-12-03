import { describe, expect, it } from 'vitest';
import { FutaExpressTracker } from './adapter.js';

const tracker = new FutaExpressTracker();

describe('FUTA Express live retrieval', () => {
  it.skipIf(!process.env.FUTA_EXPRESS_TRACKING_NUMBER)('reads the bill’s steps', async () => {
    const result = await tracker.fetch(process.env.FUTA_EXPRESS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.FUTA_EXPRESS_UNKNOWN_NUMBER ?? 'FX1234567890123';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
