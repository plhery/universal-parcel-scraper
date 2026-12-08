import { describe, expect, it } from 'vitest';
import { XdTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new XdTracker();
const sample = process.env.XD_EXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('XD Express live retrieval', () => {
  it('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    const unknown = process.env.XD_EXPRESS_UNKNOWN_NUMBER ?? 'XD00000000AU';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
