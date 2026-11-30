import { describe, expect, it } from 'vitest';
import { FiscourierTracker } from './adapter.js';

const positive = process.env.FISCOURIER_TRACKING_NUMBER;
const unknown = process.env.FISCOURIER_UNKNOWN_NUMBER;

describe('Fiscourier live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new FiscourierTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads a number the tenant does not hold as not found', async () => {
    await expect(new FiscourierTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
