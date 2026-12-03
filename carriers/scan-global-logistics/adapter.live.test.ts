import { describe, expect, it } from 'vitest';
import { ScanGlobalTracker } from './adapter.js';

const tracker = new ScanGlobalTracker();

describe('Scan Global Logistics live retrieval', () => {
  it.skipIf(!process.env.SCAN_GLOBAL_LOGISTICS_TRACKING_NUMBER)('reads the booking’s milestones', async () => {
    const result = await tracker.fetch(process.env.SCAN_GLOBAL_LOGISTICS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SCAN_GLOBAL_LOGISTICS_UNKNOWN_NUMBER ?? 'SGL1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
