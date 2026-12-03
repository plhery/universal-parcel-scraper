import { describe, expect, it } from 'vitest';
import { BuhoTracker } from './adapter.js';

const tracker = new BuhoTracker();

describe('Búho Logistics live retrieval', () => {
  it.skipIf(!process.env.BUHO_LOGISTICS_TRACKING_NUMBER)('reads the order’s status', async () => {
    const result = await tracker.fetch(process.env.BUHO_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.current_stage).toBeTruthy();
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.BUHO_LOGISTICS_UNKNOWN_NUMBER ?? 'BH1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
