import { describe, expect, it } from 'vitest';
import { ZebraTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new ZebraTracker();
const sample = process.env.ZEBRA_360_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('360 Zebra live retrieval', () => {
  it('reads the number’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/电话|末段单号|(?<![A-Z\d])1\d{10}(?!\d)/u);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ZEBRA_360_UNKNOWN_NUMBER ?? 'FWREZ00000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
