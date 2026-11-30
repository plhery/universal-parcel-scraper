import { describe, expect, it } from 'vitest';
import { A2bFiTracker } from './adapter.js';

const positive = process.env.A2B_FI_TRACKING_NUMBER;
const unknown = process.env.A2B_FI_UNKNOWN_NUMBER;

describe('A2B live retrieval', () => {
  it.skipIf(!positive)('reads the tracking log on wall clocks', async () => {
    const result = await new A2bFiTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown number as not found', async () => {
    await expect(new A2bFiTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
