import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Super Parcel Track live retrieval', () => {
  it.skipIf(!process.env.SUPER_PARCEL_TRACK_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const number = process.env.SUPER_PARCEL_TRACK_TRACKING_NUMBER!;
    const answer = await createTracker({ providers: [] }).track({ number, carrier: 'super-parcel-track' });
    expect(answer).toMatchObject({ carrier: 'super-parcel-track', source: 'super-parcel-track' });
    // The delivery carrier's lookup can follow the hand-off.
    expect(answer.attempts[0]).toMatchObject({ source: 'super-parcel-track', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.time && event.description)).toBe(true);
    await expect(direct().recognize!(number)).resolves.toMatchObject({ known: true });
  }, 60_000);

  it('reads the tracker’s answer for an unknown number as not found', async () => {
    const number = process.env.SUPER_PARCEL_TRACK_UNKNOWN_NUMBER ?? 'SP0000000000000001';
    await expect(direct().track({ number })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(direct().recognize!(number)).resolves.toEqual({ known: false });
  }, 60_000);
});
