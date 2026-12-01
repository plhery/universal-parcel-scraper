import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('17 Exp live retrieval', () => {
  it.skipIf(!process.env.SEVENTEEN_EXP_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SEVENTEEN_EXP_TRACKING_NUMBER!, carrier: '17exp' });
    expect(answer).toMatchObject({ carrier: '17exp', source: '17exp' });
    expect(answer.attempts[0]).toMatchObject({ source: '17exp', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.SEVENTEEN_EXP_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.SEVENTEEN_EXP_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
