import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Liftit live retrieval', () => {
  it.skipIf(!process.env.LIFTIT_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.LIFTIT_TRACKING_NUMBER!, carrier: 'liftit' });
    expect(answer).toMatchObject({ carrier: 'liftit', source: 'liftit' });
    expect(answer.attempts[0]).toMatchObject({ source: 'liftit', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown task code as not found', async () => {
    await expect(direct().track({ number: process.env.LIFTIT_UNKNOWN_NUMBER ?? 'TZZ00000000000000000L' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);

  it('reads an unknown order code as not found', async () => {
    await expect(direct().track({ number: 'OZZ00000000000000000L' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
