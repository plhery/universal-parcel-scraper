import { describe, expect, it } from 'vitest';
import { QiantongTracker } from './adapter.js';

describe('Qiantong Logistics live retrieval', () => {
  it.skipIf(!process.env.QIANTONG_HK_TRACKING_NUMBER)('retrieves the waybill', async () => {
    const result = await new QiantongTracker().fetch(process.env.QIANTONG_HK_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.provider_code ?? result.events![0]?.description).toBeTruthy();
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.QIANTONG_HK_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new QiantongTracker().fetch(process.env.QIANTONG_HK_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
