import { describe, expect, it } from 'vitest';
import { YongmaTracker } from './adapter.js';

const tracker = new YongmaTracker();

describe('Yongma Logis live retrieval', () => {
  it.skipIf(!process.env.YONGMA_LOGIS_TRACKING_NUMBER)('reads the order’s rows', async () => {
    const result = await tracker.fetch(process.env.YONGMA_LOGIS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.summary_only || result.events!.length > 0).toBe(true);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.YONGMA_LOGIS_UNKNOWN_NUMBER ?? '123456789012';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
