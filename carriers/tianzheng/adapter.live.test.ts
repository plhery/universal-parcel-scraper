import { describe, expect, it } from 'vitest';
import { TianzhengTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and a string the tracker does not hold.
const NUMBER = process.env.TIANZHENG_TRACKING_NUMBER ?? 'TZTEU0000014323YQ';
const UNKNOWN = process.env.TIANZHENG_UNKNOWN_NUMBER ?? 'QQZZ12345';

describe('Tianzheng International Freight live retrieval', () => {
  it('retrieves the waybill history', async () => {
    const result = await new TianzhengTracker().fetch(NUMBER, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(new TianzhengTracker().fetch(UNKNOWN, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
