import { describe, expect, it } from 'vitest';
import { RedExpressTracker } from './adapter.js';

describe('Red Express live retrieval', () => {
  it.skipIf(!process.env.RED_EXPRESS_TRACKING_NUMBER)('retrieves the waybill status', async () => {
    const result = await new RedExpressTracker().fetch(process.env.RED_EXPRESS_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.last_status_text).toBeTruthy();
  }, 45_000);

  it.skipIf(!process.env.RED_EXPRESS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new RedExpressTracker().fetch(process.env.RED_EXPRESS_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
