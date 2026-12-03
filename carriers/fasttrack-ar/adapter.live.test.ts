import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { FastTrackTracker } from './adapter.js';

describe('Fast Track live retrieval', () => {
  it.skipIf(!process.env.FASTTRACK_AR_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.FASTTRACK_AR_TRACKING_NUMBER!, carrier: 'fasttrack-ar' });
    expect(answer).toMatchObject({ carrier: 'fasttrack-ar', source: 'fasttrack-ar' });
    expect(answer.attempts[0]).toMatchObject({ source: 'fasttrack-ar', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  // The international service fails on a code it does not hold, so only the national one can say not found.
  it('reads an unknown code as not found on the national service', async () => {
    await expect(new FastTrackTracker().read(process.env.FASTTRACK_AR_UNKNOWN_NUMBER ?? 'FT0000000001', 'nacional', AbortSignal.timeout(20_000), 20_000))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
