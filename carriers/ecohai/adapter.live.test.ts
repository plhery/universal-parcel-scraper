import { describe, expect, it } from 'vitest';
import { EcohaiTracker } from './adapter.js';

const tracker = new EcohaiTracker();

describe('Ecohai live retrieval', () => {
  it.skipIf(!process.env.ECOHAI_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.ECOHAI_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ECOHAI_UNKNOWN_NUMBER ?? '123456789011';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
