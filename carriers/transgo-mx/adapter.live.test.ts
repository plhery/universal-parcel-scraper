import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TransGo live retrieval', () => {
  it.skipIf(!process.env.TRANSGO_MX_TRACKING_NUMBER)('retrieves the history of the requested guide with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TRANSGO_MX_TRACKING_NUMBER!, carrier: 'transgo-mx' });
    expect(answer).toMatchObject({ carrier: 'transgo-mx', source: 'transgo-mx' });
    expect(answer.attempts[0]).toMatchObject({ source: 'transgo-mx', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown guide as not found', async () => {
    await expect(direct().track({ number: process.env.TRANSGO_MX_UNKNOWN_NUMBER ?? 'TG000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
