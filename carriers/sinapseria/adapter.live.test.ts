import { describe, expect, it } from 'vitest';
import { SinapseriaTracker } from './adapter.js';

const positive = process.env.SINAPSERIA_TRACKING_NUMBER;
const unknown = process.env.SINAPSERIA_UNKNOWN_NUMBER;

describe('Sinapseria live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new SinapseriaTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown AWB as not found', async () => {
    await expect(new SinapseriaTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
