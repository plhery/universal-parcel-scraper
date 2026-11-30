import { describe, expect, it } from 'vitest';
import { LionQueenTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and a string the tracker holds no order under.
const NUMBER = process.env.LION_QUEEN_TRACKING_NUMBER ?? '6A07057876114';
const UNKNOWN = process.env.LION_QUEEN_UNKNOWN_NUMBER ?? 'QQZZ12345';

describe('Lion Queen live retrieval', () => {
  it('retrieves the order history', async () => {
    const result = await new LionQueenTracker().fetch(NUMBER, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    // Every row keeps its wall clock; one dated on the destination's zone is not ahead of the lookup.
    expect(result.events!.every((event) => event.description && event.local_time
      && (!event.time || Date.parse(event.time) <= Date.now()))).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(new LionQueenTracker().fetch(UNKNOWN, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
