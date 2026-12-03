import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pointpack live retrieval', () => {
  it.skipIf(!process.env.POINTPACK_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.POINTPACK_TRACKING_NUMBER!, carrier: 'pointpack' });
    expect(answer).toMatchObject({ carrier: 'pointpack', source: 'pointpack' });
    expect(answer.attempts[0]).toMatchObject({ source: 'pointpack', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.POINTPACK_UNKNOWN_NUMBER ?? 'PX9999999901' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
