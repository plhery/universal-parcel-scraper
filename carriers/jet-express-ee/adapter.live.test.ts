import { describe, expect, it } from 'vitest';
import { JetExpressTracker } from './adapter.js';

const positive = process.env.JET_EXPRESS_EE_TRACKING_NUMBER;
const unknown = process.env.JET_EXPRESS_EE_UNKNOWN_NUMBER;

describe('Jet Express live retrieval', () => {
  it.skipIf(!positive)('reads the tracking log on wall clocks', async () => {
    const result = await new JetExpressTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an unknown number as not found', async () => {
    await expect(new JetExpressTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
