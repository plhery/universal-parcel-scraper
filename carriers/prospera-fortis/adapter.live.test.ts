import { describe, expect, it } from 'vitest';
import { ProsperaFortisTracker } from './adapter.js';

describe('Prospera Fortis live retrieval', () => {
  it.skipIf(!process.env.PROSPERA_FORTIS_TRACKING_NUMBER)('retrieves the parcel’s history', async () => {
    const result = await new ProsperaFortisTracker().fetch(process.env.PROSPERA_FORTIS_TRACKING_NUMBER!);
    expect(result.events!.length).toBeGreaterThan(0);
    // Every scan keeps the wall clock the tracker gives it.
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.PROSPERA_FORTIS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(new ProsperaFortisTracker().fetch(process.env.PROSPERA_FORTIS_UNKNOWN_NUMBER!)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
