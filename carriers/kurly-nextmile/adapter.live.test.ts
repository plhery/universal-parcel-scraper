import { describe, expect, it } from 'vitest';
import { KurlyNextmileTracker } from './adapter.js';

const tracker = new KurlyNextmileTracker();

describe('Kurly Next Mile live retrieval', () => {
  it.skipIf(!process.env.KURLY_NEXTMILE_TRACKING_NUMBER)('reads the waybill’s rows', async () => {
    const result = await tracker.fetch(process.env.KURLY_NEXTMILE_TRACKING_NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.KURLY_NEXTMILE_UNKNOWN_NUMBER ?? '123456789012';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
