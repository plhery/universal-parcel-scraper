import { describe, expect, it } from 'vitest';
import { TapuzTracker } from './adapter.js';

const tracker = new TapuzTracker();

describe('Tapuz Delivery live retrieval', () => {
  it.skipIf(!process.env.TAPUZ_DELIVERY_TRACKING_NUMBER)('reads the delivery’s status', async () => {
    const result = await tracker.fetch(process.env.TAPUZ_DELIVERY_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.last_status_text).toBeTruthy();
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.TAPUZ_DELIVERY_UNKNOWN_NUMBER ?? '987654321098';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
