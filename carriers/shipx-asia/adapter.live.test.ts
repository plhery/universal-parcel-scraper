import { describe, expect, it } from 'vitest';
import { ShipxTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new ShipxTracker();
// The tracking page's example parcel, unless another number is given.
const NUMBER = process.env.SHIPX_ASIA_TRACKING_NUMBER ?? numbers.records.find((record) => record.role === 'shipment')!.number;

describe('ShipX live retrieval', () => {
  it('reads the shipment’s rows', async () => {
    const result = await tracker.fetch(NUMBER, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && (event.time || event.local_time))).toBe(true);
    if (!process.env.SHIPX_ASIA_TRACKING_NUMBER) expect(result).toMatchObject({ current_stage: 'delivered', destination_country: 'DE' });
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SHIPX_ASIA_UNKNOWN_NUMBER ?? 'AB1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
