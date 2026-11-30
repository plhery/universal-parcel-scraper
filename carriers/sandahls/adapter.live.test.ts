import { describe, expect, it } from 'vitest';
import { SandahlsTracker } from './adapter.js';

const positive = process.env.SANDAHLS_TRACKING_NUMBER;
const unknown = process.env.SANDAHLS_UNKNOWN_NUMBER;

describe('Sandahls live retrieval', () => {
  it.skipIf(!positive)('reads the tracking log on wall clocks', async () => {
    const result = await new SandahlsTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown number as not found', async () => {
    await expect(new SandahlsTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
