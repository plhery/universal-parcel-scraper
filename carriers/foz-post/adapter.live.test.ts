import { describe, expect, it } from 'vitest';
import { FozPostTracker } from './adapter.js';

describe('Foz Post live retrieval', () => {
  it.skipIf(!process.env.FOZ_POST_TRACKING_NUMBER)('retrieves the history of the requested shipment', async () => {
    const result = await new FozPostTracker().fetch(process.env.FOZ_POST_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the page's wall clock, and the proof of delivery's recipient is never read.
    expect(result.events!.every((event) => event.description && event.time === undefined
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(String(event.local_time)))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Recebido/);
  }, 45_000);

  it.skipIf(!process.env.FOZ_POST_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new FozPostTracker().fetch(process.env.FOZ_POST_UNKNOWN_NUMBER!, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
