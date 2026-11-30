import { describe, expect, it } from 'vitest';
import { RojasExpressTracker } from './adapter.js';

const positive = process.env.ROJAS_EXPRESS_TRACKING_NUMBER;
const unknown = process.env.ROJAS_EXPRESS_UNKNOWN_NUMBER;

describe('Rojas Express live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new RojasExpressTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads a number the tenant does not hold as not found', async () => {
    await expect(new RojasExpressTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
