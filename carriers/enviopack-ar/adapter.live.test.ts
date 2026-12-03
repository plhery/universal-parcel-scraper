import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Envíopack Argentina live retrieval', () => {
  it.skipIf(!process.env.ENVIOPACK_AR_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ENVIOPACK_AR_TRACKING_NUMBER!, carrier: 'enviopack-ar' });
    expect(answer).toMatchObject({ carrier: 'enviopack-ar', source: 'enviopack-ar' });
    expect(answer.attempts[0]).toMatchObject({ source: 'enviopack-ar', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.ENVIOPACK_AR_UNKNOWN_NUMBER ?? 'EPZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
