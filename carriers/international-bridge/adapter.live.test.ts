import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('International Bridge live retrieval', () => {
  it.skipIf(!process.env.INTERNATIONAL_BRIDGE_TRACKING_NUMBER)('retrieves the history of the requested package with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.INTERNATIONAL_BRIDGE_TRACKING_NUMBER!, carrier: 'international-bridge' });
    expect(answer).toMatchObject({ carrier: 'international-bridge', source: 'international-bridge' });
    expect(answer.attempts[0]).toMatchObject({ source: 'international-bridge', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.INTERNATIONAL_BRIDGE_UNKNOWN_NUMBER ?? 'IBZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
