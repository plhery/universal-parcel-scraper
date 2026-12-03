import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Danniao Express live retrieval', () => {
  it.skipIf(!process.env.DANNIAO_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DANNIAO_TRACKING_NUMBER!, carrier: 'danniao' });
    expect(answer).toMatchObject({ carrier: 'danniao', source: 'danniao' });
    expect(answer.attempts[0]).toMatchObject({ source: 'danniao', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.DANNIAO_UNKNOWN_NUMBER ?? 'DNZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
