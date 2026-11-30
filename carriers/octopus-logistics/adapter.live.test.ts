import { describe, expect, it } from 'vitest';
import { OctopusTracker } from './adapter.js';

describe('Octopus Cross-Border Logistics live retrieval', () => {
  it.skipIf(!process.env.OCTOPUS_LOGISTICS_TRACKING_NUMBER)('retrieves the waybill history', async () => {
    const result = await new OctopusTracker().fetch(process.env.OCTOPUS_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);
  it.skipIf(!process.env.OCTOPUS_LOGISTICS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new OctopusTracker().fetch(process.env.OCTOPUS_LOGISTICS_UNKNOWN_NUMBER!, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
