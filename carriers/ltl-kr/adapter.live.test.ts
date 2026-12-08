import { describe, expect, it } from 'vitest';
import { LtlKrTracker } from './adapter.js';

const tracker = new LtlKrTracker();

describe('LTL KR live retrieval', () => {
  it.skipIf(!process.env.LTL_KR_TRACKING_NUMBER)('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(process.env.LTL_KR_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.LTL_KR_UNKNOWN_NUMBER ?? 'L000000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
