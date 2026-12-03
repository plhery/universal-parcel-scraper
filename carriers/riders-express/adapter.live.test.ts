import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Riders Express live retrieval', () => {
  it.skipIf(!process.env.RIDERS_EXPRESS_TRACKING_NUMBER)('retrieves the status of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.RIDERS_EXPRESS_TRACKING_NUMBER!, carrier: 'riders-express' });
    expect(answer).toMatchObject({ carrier: 'riders-express', source: 'riders-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'riders-express', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.RIDERS_EXPRESS_UNKNOWN_NUMBER ?? 'RX0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
