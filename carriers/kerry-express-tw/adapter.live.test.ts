import { describe, expect, it } from 'vitest';
import { KerryExpressTwTracker } from './adapter.js';

const tracker = new KerryExpressTwTracker();

describe('KE 嘉里快遞 live retrieval', () => {
  it.skipIf(!process.env.KERRY_EXPRESS_TW_TRACKING_NUMBER)('reads the rows of the consignment', async () => {
    const result = await tracker.fetch(process.env.KERRY_EXPRESS_TW_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.KERRY_EXPRESS_TW_UNKNOWN_NUMBER ?? '12345678';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
