import { describe, expect, it } from 'vitest';
import { AltcampExpressTracker } from './adapter.js';

const positive = process.env.ALTCAMP_EXPRESS_TRACKING_NUMBER;
const unknown = process.env.ALTCAMP_EXPRESS_UNKNOWN_NUMBER;

describe('Altcamp Express live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new AltcampExpressTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads a number the tenant does not hold as not found', async () => {
    await expect(new AltcampExpressTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
