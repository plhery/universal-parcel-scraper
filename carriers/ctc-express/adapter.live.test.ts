import { afterAll, describe, expect, it } from 'vitest';
import { CtcExpressTracker } from './adapter.js';

const tracker = new CtcExpressTracker();
afterAll(() => tracker.close());

describe('CTC Express live retrieval', () => {
  it.skipIf(!process.env.CTC_EXPRESS_TRACKING_NUMBER)('reads the picture code and the rows of the consignment', async () => {
    const result = await tracker.fetch(process.env.CTC_EXPRESS_TRACKING_NUMBER!, { budgetMs: 40_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 60_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.CTC_EXPRESS_UNKNOWN_NUMBER ?? '987654321098';
    await expect(tracker.fetch(unknown, { budgetMs: 40_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
