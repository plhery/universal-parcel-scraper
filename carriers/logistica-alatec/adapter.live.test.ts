import { describe, expect, it } from 'vitest';
import { LogisticaAlatecTracker } from './adapter.js';

const positive = process.env.LOGISTICA_ALATEC_TRACKING_NUMBER;
const unknown = process.env.LOGISTICA_ALATEC_UNKNOWN_NUMBER;

describe('Logística Alatec live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new LogisticaAlatecTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads a number the tenant does not hold as not found', async () => {
    await expect(new LogisticaAlatecTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
