import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Trailer Bridge live retrieval', () => {
  it.skipIf(!process.env.TRAILER_BRIDGE_TRACKING_NUMBER)('retrieves the status of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TRAILER_BRIDGE_TRACKING_NUMBER!, carrier: 'trailer-bridge' });
    expect(answer).toMatchObject({ carrier: 'trailer-bridge', source: 'trailer-bridge' });
    expect(answer.attempts[0]).toMatchObject({ source: 'trailer-bridge', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.TRAILER_BRIDGE_UNKNOWN_NUMBER ?? 'ZZZU9999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
