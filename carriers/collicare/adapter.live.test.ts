import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ColliCare live retrieval', () => {
  it.skipIf(!process.env.COLLICARE_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.COLLICARE_TRACKING_NUMBER!, carrier: 'collicare' });
    expect(answer).toMatchObject({ carrier: 'collicare', source: 'collicare' });
    expect(answer.attempts[0]).toMatchObject({ source: 'collicare', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.COLLICARE_UNKNOWN_NUMBER ?? '70000000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
