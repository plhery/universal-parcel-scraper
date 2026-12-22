import { describe, expect, it } from 'vitest';
import { KimigoTracker } from './adapter.js';

const tracker = new KimigoTracker();

describe('Kimigo live retrieval', () => {
  it.skipIf(!process.env.KIMIGO_TRACKING_NUMBER)('reads the parcel\'s dated steps', async () => {
    const result = await tracker.fetch(process.env.KIMIGO_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown code as not found', async () => {
    const unknown = process.env.KIMIGO_UNKNOWN_NUMBER ?? 'TEST0000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
