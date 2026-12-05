import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Miles Express live retrieval', () => {
  it.skipIf(!process.env.MILES_EXPRESS_TRACKING_NUMBER)('retrieves the status of the requested booking with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MILES_EXPRESS_TRACKING_NUMBER!, carrier: 'miles-express' });
    expect(answer).toMatchObject({ carrier: 'miles-express', source: 'miles-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'miles-express', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 60_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MILES_EXPRESS_UNKNOWN_NUMBER ?? 'MXZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
