import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Parceljet live retrieval', () => {
  it.skipIf(!process.env.PARCELJET_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PARCELJET_TRACKING_NUMBER!, carrier: 'parceljet' });
    expect(answer).toMatchObject({ carrier: 'parceljet', source: 'parceljet' });
    expect(answer.attempts[0]).toMatchObject({ source: 'parceljet', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.PARCELJET_UNKNOWN_NUMBER ?? 'PJ00000000017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
