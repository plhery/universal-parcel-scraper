import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Reliable Logistics live retrieval', () => {
  it.skipIf(!process.env.RELIABLE_LOGISTICS_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.RELIABLE_LOGISTICS_TRACKING_NUMBER!, carrier: 'reliable-logistics' });
    expect(answer).toMatchObject({ carrier: 'reliable-logistics', source: 'reliable-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'reliable-logistics', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.RELIABLE_LOGISTICS_UNKNOWN_NUMBER ?? 'RLZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
