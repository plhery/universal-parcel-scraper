import { describe, expect, it } from 'vitest';
import { TransExpressTracker } from './adapter.js';

const tracker = new TransExpressTracker();

describe('Trans Express live retrieval', () => {
  it.skipIf(!process.env.TRANS_EXPRESS_TRACKING_NUMBER)('reads the parcel\'s rows', async () => {
    const result = await tracker.fetch(process.env.TRANS_EXPRESS_TRACKING_NUMBER!, { budgetMs: 25_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 35_000);

  it('reads a waybill the service does not hold as not found', async () => {
    const unknown = process.env.TRANS_EXPRESS_UNKNOWN_NUMBER ?? 'TEST000000';
    await expect(tracker.fetch(unknown, { budgetMs: 25_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 35_000);
});
