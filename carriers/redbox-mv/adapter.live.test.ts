import { describe, expect, it } from 'vitest';
import { RedboxTracker } from './adapter.js';

const tracker = new RedboxTracker();

describe('Redbox live retrieval', () => {
  it.skipIf(!process.env.REDBOX_TRACKING_NUMBER)('reads the parcel\'s log', async () => {
    const result = await tracker.fetch(process.env.REDBOX_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.REDBOX_UNKNOWN_NUMBER ?? 'RB1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
