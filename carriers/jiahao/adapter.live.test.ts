import { describe, expect, it } from 'vitest';
import { JiahaoTracker } from './adapter.js';

describe('Jiahao International live retrieval', () => {
  it.skipIf(!process.env.JIAHAO_TRACKING_NUMBER)('retrieves the waybill history', async () => {
    const result = await new JiahaoTracker().fetch(process.env.JIAHAO_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);
  it.skipIf(!process.env.JIAHAO_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new JiahaoTracker().fetch(process.env.JIAHAO_UNKNOWN_NUMBER!, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
