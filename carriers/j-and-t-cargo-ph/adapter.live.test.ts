import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

describe('J&T Cargo Philippines live retrieval', () => {
  it.skipIf(!process.env.J_AND_T_CARGO_PH_TRACKING_NUMBER)('retrieves the waybill’s own history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.J_AND_T_CARGO_PH_TRACKING_NUMBER!, carrier: 'j-and-t-cargo-ph' });
    expect(answer).toMatchObject({ carrier: 'j-and-t-cargo-ph', source: 'j-and-t-cargo-ph', attempts: [{ source: 'j-and-t-cargo-ph', kind: 'ok' }] });
    expect(answer.result.events.length).toBeGreaterThan(0);
  });

  it.skipIf(!process.env.J_AND_T_CARGO_PH_UNKNOWN_NUMBER)('keeps the placeholder of a waybill the network does not hold inconclusive', async () => {
    const direct = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(direct.track({ number: process.env.J_AND_T_CARGO_PH_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  });
});
