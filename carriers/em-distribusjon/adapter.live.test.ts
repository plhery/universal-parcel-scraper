import { describe, expect, it } from 'vitest';
import { EmDistribusjonTracker } from './adapter.js';

const positive = process.env.EM_DISTRIBUSJON_TRACKING_NUMBER;
const unknown = process.env.EM_DISTRIBUSJON_UNKNOWN_NUMBER;

describe('EM Distribusjon live retrieval', () => {
  it.skipIf(!positive)('reads the tracking log on wall clocks', async () => {
    const result = await new EmDistribusjonTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown number as not found', async () => {
    await expect(new EmDistribusjonTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
