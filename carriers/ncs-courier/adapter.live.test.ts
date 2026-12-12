import { describe, expect, it } from 'vitest';
import { NcsTracker } from './adapter.js';

const tracker = new NcsTracker();

describe('NCS Kurir live retrieval', () => {
  it.skipIf(!process.env.NCS_TRACKING_NUMBER)('reads the card’s scans', async () => {
    const result = await tracker.fetch(process.env.NCS_TRACKING_NUMBER!, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2})?$/.test(String(event.local_time)))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/ReferenceNumber|Recipient|RelationName|Latitude|Longitude/);
  }, 40_000);

  it('reads an unknown waybill as not found', async () => {
    const unknown = process.env.NCS_UNKNOWN_NUMBER ?? 'ZZ0000000000';
    await expect(tracker.fetch(unknown, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});
