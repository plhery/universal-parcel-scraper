import { describe, expect, it } from 'vitest';
import { AslTracker } from './adapter.js';

const tracker = new AslTracker();
const NUMBER = process.env.ASL_ASIA_TRACKING_NUMBER;

describe('ASL live retrieval', () => {
  // No public page shows a real number, so the found check runs only with one given outside the repository.
  it.skipIf(!NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ASL_ASIA_UNKNOWN_NUMBER ?? 'ASL1000000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
