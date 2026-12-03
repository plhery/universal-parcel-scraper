import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Perú Box Air live retrieval', () => {
  it.skipIf(!process.env.PERU_BOX_AIR_TRACKING_NUMBER)('retrieves the history of the requested guide with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PERU_BOX_AIR_TRACKING_NUMBER!, carrier: 'peru-box-air' });
    expect(answer).toMatchObject({ carrier: 'peru-box-air', source: 'peru-box-air' });
    expect(answer.attempts[0]).toMatchObject({ source: 'peru-box-air', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 75_000);

  it('reads an unknown guide as not found', async () => {
    await expect(direct().track({ number: process.env.PERU_BOX_AIR_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 75_000);
});
