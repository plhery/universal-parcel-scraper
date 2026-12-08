import { describe, expect, it } from 'vitest';
import { CanadaAirTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new CanadaAirTracker();
const sample = process.env.CANADA_AIR_EXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Canada Air Express live retrieval', () => {
  it('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.CANADA_AIR_EXPRESS_UNKNOWN_NUMBER ?? 'QX0000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
