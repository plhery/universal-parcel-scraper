import { describe, expect, it } from 'vitest';
import { SkynetFrTracker } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = new SkynetFrTracker();
const sample = process.env.SKYNET_FR_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('SkyNet France live retrieval', () => {
  it('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(sample, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    const unknown = process.env.SKYNET_FR_UNKNOWN_NUMBER ?? 'FR000000000HD';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
