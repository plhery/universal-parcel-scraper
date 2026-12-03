import { describe, expect, it } from 'vitest';
import { LineOneTracker } from './adapter.js';

const tracker = new LineOneTracker();

describe('Line-1 Logistics live retrieval', () => {
  it.skipIf(!process.env.LINE_1_LOGISTICS_TRACKING_NUMBER)('reads the shipment’s traces', async () => {
    const result = await tracker.fetch(process.env.LINE_1_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.local_time || event.time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.LINE_1_LOGISTICS_UNKNOWN_NUMBER ?? 'L1T1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
