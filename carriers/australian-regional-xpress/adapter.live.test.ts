import { describe, expect, it } from 'vitest';
import { ArxTracker } from './adapter.js';

const tracker = new ArxTracker();

describe('Australian Regional Xpress live retrieval', () => {
  it.skipIf(!process.env.ARX_TRACKING_NUMBER)('reads the parcel\'s scans', async () => {
    const result = await tracker.fetch(process.env.ARX_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads the form\'s own example as not found', async () => {
    const unknown = process.env.ARX_UNKNOWN_NUMBER ?? 'ARX0000128000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
