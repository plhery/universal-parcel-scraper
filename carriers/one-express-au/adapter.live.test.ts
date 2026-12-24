import { afterAll, describe, expect, it } from 'vitest';
import { OneExpressTracker } from './adapter.js';

const tracker = new OneExpressTracker();
afterAll(() => tracker.close());

describe('OneExpress live retrieval', () => {
  it.skipIf(!process.env.ONE_EXPRESS_AU_TRACKING_NUMBER)('reads the verify code and the rows of the whole parcel', async () => {
    const result = await tracker.fetch(process.env.ONE_EXPRESS_AU_TRACKING_NUMBER!, { budgetMs: 40_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 60_000);

  it("reads EMS's public sample, a parcel it does not carry, as not found", async () => {
    await expect(tracker.fetch('EB865157741CN', { budgetMs: 40_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
