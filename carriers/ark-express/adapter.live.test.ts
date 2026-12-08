import { describe, expect, it } from 'vitest';
import { ArkTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new ArkTracker();
const sample = process.env.ARK_EXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('ARK Express live retrieval', () => {
  it('reads the order’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown order as inconclusive, as the search says so for a failure too', async () => {
    const unknown = process.env.ARK_EXPRESS_UNKNOWN_NUMBER ?? 'AS0000000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 30_000);
});
