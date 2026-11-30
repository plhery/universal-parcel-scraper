import { describe, expect, it } from 'vitest';
import { AusdirectTracker } from './adapter.js';

describe('Ausdirect live retrieval', () => {
  it.skipIf(!process.env.AUSDIRECT_TRACKING_NUMBER)('retrieves the waybill history', async () => {
    const result = await new AusdirectTracker().fetch(process.env.AUSDIRECT_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);
  it.skipIf(!process.env.AUSDIRECT_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new AusdirectTracker().fetch(process.env.AUSDIRECT_UNKNOWN_NUMBER!, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
