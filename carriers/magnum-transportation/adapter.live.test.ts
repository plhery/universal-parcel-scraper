import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Magnum Transportation live retrieval', () => {
  it.skipIf(!process.env.MAGNUM_TRANSPORTATION_TRACKING_NUMBER)('retrieves the history of the requested bill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MAGNUM_TRANSPORTATION_TRACKING_NUMBER!, carrier: 'magnum-transportation' });
    expect(answer).toMatchObject({ carrier: 'magnum-transportation', source: 'magnum-transportation' });
    expect(answer.attempts[0]).toMatchObject({ source: 'magnum-transportation', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MAGNUM_TRANSPORTATION_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
