import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SST Express live retrieval', () => {
  it.skipIf(!process.env.NEGE_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.NEGE_TRACKING_NUMBER!, carrier: 'nege' });
    expect(answer).toMatchObject({ carrier: 'nege', source: 'nege' });
    expect(answer.attempts[0]).toMatchObject({ source: 'nege', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.NEGE_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
