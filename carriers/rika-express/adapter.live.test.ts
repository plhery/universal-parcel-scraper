import { describe, expect, it } from 'vitest';
import { RikaTracker } from './adapter.js';

const tracker = new RikaTracker();

describe('RIKA Express-Mail live retrieval', () => {
  it.skipIf(!process.env.RIKA_EXPRESS_TRACKING_NUMBER)('reads the order’s scans', async () => {
    const result = await tracker.fetch(process.env.RIKA_EXPRESS_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.RIKA_EXPRESS_UNKNOWN_NUMBER ?? '4719305528163';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
