import { describe, expect, it } from 'vitest';
import { XportelTracker } from './adapter.js';

const tracker = new XportelTracker();

describe('Xportel live retrieval', () => {
  it.skipIf(!process.env.XPORTEL_TRACKING_NUMBER)('reads the order\'s checkpoints', async () => {
    const result = await tracker.fetch(process.env.XPORTEL_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.XPORTEL_UNKNOWN_NUMBER ?? 'XP19700105895';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
