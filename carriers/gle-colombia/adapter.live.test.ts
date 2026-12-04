import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('G.L.E. live retrieval', () => {
  it.skipIf(!process.env.GLE_COLOMBIA_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GLE_COLOMBIA_TRACKING_NUMBER!, carrier: 'gle-colombia' });
    expect(answer).toMatchObject({ carrier: 'gle-colombia', source: 'gle-colombia' });
    expect(answer.attempts[0]).toMatchObject({ source: 'gle-colombia', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.GLE_COLOMBIA_UNKNOWN_NUMBER ?? '99999999990' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
