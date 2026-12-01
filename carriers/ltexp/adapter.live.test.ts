import { describe, expect, it } from 'vitest';
import { LtexpTracker } from './adapter.js';

const positive = process.env.LTEXP_TRACKING_NUMBER;
const unknown = process.env.LTEXP_UNKNOWN_NUMBER;
const tracker = new LtexpTracker();

describe('ltexp live guest retrieval', () => {
  it.skipIf(!positive)('reads history on wall clocks for the whole waybill', async () => {
    const result = await tracker.fetch(positive!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.description && event.local_time && (!event.time || event.time_zone_basis))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/shipper_hawbcode|channel_hawbcode/);
  }, 30_000);
  it.skipIf(!unknown)('reports an unknown waybill as not found', async () => {
    await expect(tracker.fetch(unknown!, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
