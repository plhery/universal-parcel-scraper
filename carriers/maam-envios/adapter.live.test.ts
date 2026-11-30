import { describe, expect, it } from 'vitest';
import { MaamEnviosTracker } from './adapter.js';

const positive = process.env.MAAM_ENVIOS_TRACKING_NUMBER;
const unknown = process.env.MAAM_ENVIOS_UNKNOWN_NUMBER;

describe('MAAM Envíos live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await new MaamEnviosTracker().fetch(positive!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads a number the tenant does not hold as not found', async () => {
    await expect(new MaamEnviosTracker().fetch(unknown!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
