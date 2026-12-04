import { describe, expect, it } from 'vitest';
import { OuxiangTracker } from './adapter.js';

describe('Ouxiang live retrieval', () => {
  it.skipIf(!process.env.OUXIANG_OVERSIZE_TRACKING_NUMBER)('retrieves the waybill status', async () => {
    const result = await new OuxiangTracker().fetch(process.env.OUXIANG_OVERSIZE_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.last_status_text).toBeTruthy();
  }, 45_000);

  it.skipIf(!process.env.OUXIANG_OVERSIZE_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new OuxiangTracker().fetch(process.env.OUXIANG_OVERSIZE_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
