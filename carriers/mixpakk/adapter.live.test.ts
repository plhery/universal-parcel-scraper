import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mixpakk live retrieval', () => {
  it.skipIf(!process.env.MIXPAKK_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MIXPAKK_TRACKING_NUMBER!, carrier: 'mixpakk' });
    expect(answer).toMatchObject({ carrier: 'mixpakk', source: 'mixpakk' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mixpakk', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MIXPAKK_UNKNOWN_NUMBER ?? 'MXZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
