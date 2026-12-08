import { describe, expect, it } from 'vitest';
import { YfhexTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new YfhexTracker();
const sample = process.env.YFHEX_TRACKING_NUMBER ?? numbers.records.find((record) => !record.quarantine)!.number;

describe('YFHEX live retrieval', () => {
  it('reads the number’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
    expect(JSON.stringify(result.events)).not.toMatch(/扫描员|业务员|热线|致电|中转单号|Timezone|(?<![A-Z\d])1\d{10}(?!\d)/u);
  }, 30_000);

  it('reads a number its express lookup does not list as inconclusive', async () => {
    const unknown = process.env.YFHEX_UNKNOWN_NUMBER ?? '261000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'express_not_found' });
  }, 30_000);
});
