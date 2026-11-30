import { describe, expect, it } from 'vitest';
import { DekunTracker } from './adapter.js';

// Dekun answers only mainland Chinese addresses: run these through an exit there.
const positive = process.env.DEKUN_LOGISTICS_TRACKING_NUMBER;
const unknown = process.env.DEKUN_LOGISTICS_UNKNOWN_NUMBER;
const tracker = new DekunTracker();

describe('dekun-logistics live guest retrieval', () => {
  it.skipIf(!positive)('reads history with instants for the whole waybill', async () => {
    const result = await tracker.fetch(positive!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.time && !event.local_time && event.description)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/电话|如有疑问|1[3-9]\d{9}/);
  }, 30_000);
  it.skipIf(!unknown)('reports an unknown waybill as not found', async () => {
    await expect(tracker.fetch(unknown!, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
