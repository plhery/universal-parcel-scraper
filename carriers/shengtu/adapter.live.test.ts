import { describe, expect, it } from 'vitest';
import { ShengtuTracker } from './adapter.js';

// ParcelPanel's public sample, unless another is set outside the repository, and an unused number in SHENGTU's layout.
const NUMBER = process.env.SHENGTU_TRACKING_NUMBER ?? 'ST0000294078NB';
const UNKNOWN = process.env.SHENGTU_UNKNOWN_NUMBER ?? 'ST0000000000NB';

describe('SHENGTU live retrieval', () => {
  it('retrieves the waybill history', async () => {
    const result = await new ShengtuTracker().fetch(NUMBER);
    expect(result.events!.length).toBeGreaterThan(0);
    // The line's rows read on the tracker's Beijing clock, none still ahead of the lookup; the ones abroad keep their wall clocks.
    expect(result.events!.every((event) => event.description && (event.time ? Date.parse(event.time) <= Date.now() : event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(new ShengtuTracker().fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
