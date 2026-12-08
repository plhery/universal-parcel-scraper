import { describe, expect, it } from 'vitest';
import { SgxpressTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new SgxpressTracker();
const sample = process.env.SGXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('SGXpress live retrieval', () => {
  it('reads the number’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
    expect(JSON.stringify(result.events)).not.toMatch(/电话|联系|地址|转运单号|(?<![A-Z\d])1\d{10}(?!\d)/u);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SGXPRESS_UNKNOWN_NUMBER ?? '290000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
