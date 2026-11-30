import { describe, expect, it } from 'vitest';
import { ShengfengTracker } from './adapter.js';

// Shengfeng's tracker answers only mainland Chinese addresses: run these through an exit there.
const positive = process.env.SHENGFENG_LOGISTICS_TRACKING_NUMBER;
const unknown = process.env.SHENGFENG_LOGISTICS_UNKNOWN_NUMBER;
const tracker = new ShengfengTracker();

describe('shengfeng-logistics live guest retrieval', () => {
  it.skipIf(!positive)('reads history with wall clocks for the whole waybill', async () => {
    const result = await tracker.fetch(positive!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.local_time && !event.time && event.description)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/电话|签收人|1[3-9]\d{9}/);
  }, 30_000);
  it.skipIf(!unknown)('reports an unknown waybill as not found', async () => {
    await expect(tracker.fetch(unknown!, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
