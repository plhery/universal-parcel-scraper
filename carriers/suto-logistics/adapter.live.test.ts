import { describe, expect, it } from 'vitest';
import { SutoTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new SutoTracker();
const sample = process.env.SUTO_LOGISTICS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Suto Logistics live retrieval', () => {
  it('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SUTO_LOGISTICS_UNKNOWN_NUMBER ?? '1234567890123';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
