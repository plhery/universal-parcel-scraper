import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CARRY FLAP live retrieval', () => {
  it.skipIf(!process.env.CARRY_FLAP_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CARRY_FLAP_TRACKING_NUMBER!, carrier: 'carry-flap' });
    expect(answer).toMatchObject({ carrier: 'carry-flap', source: 'carry-flap' });
    expect(answer.attempts[0]).toMatchObject({ source: 'carry-flap', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.CARRY_FLAP_UNKNOWN_NUMBER ?? '999900000017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
