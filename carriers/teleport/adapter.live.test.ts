import { describe, expect, it } from 'vitest';
import { TeleportTracker } from './adapter.js';

const tracker = new TeleportTracker();
const NUMBER = process.env.TELEPORT_TRACKING_NUMBER;

describe('Teleport live retrieval', () => {
  // No public page shows a real number, so the found check runs only with one given outside the repository.
  it.skipIf(!NUMBER)('reads the shipment’s rows', async () => {
    const result = await tracker.fetch(NUMBER!, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.TELEPORT_UNKNOWN_NUMBER ?? 'TNTZ12345678901234MY';
    await expect(tracker.fetch(unknown, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
