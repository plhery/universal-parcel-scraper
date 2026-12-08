import { describe, expect, it } from 'vitest';
import { SuningTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new SuningTracker();
const sample = process.env.SUNING_LOGISTICS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Suning Logistics live retrieval', () => {
  it('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SUNING_LOGISTICS_UNKNOWN_NUMBER ?? 'SN0000000000001';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
