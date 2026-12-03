import { describe, expect, it } from 'vitest';
import { AtmadTracker } from './adapter.js';

const tracker = new AtmadTracker();

describe('ATMAD Global Cargo live retrieval', () => {
  it.skipIf(!process.env.ATMAD_GLOBAL_CARGO_TRACKING_NUMBER)('reads the parcel’s rows', async () => {
    const result = await tracker.fetch(process.env.ATMAD_GLOBAL_CARGO_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.ATMAD_GLOBAL_CARGO_UNKNOWN_NUMBER ?? 'AT1234567890';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
