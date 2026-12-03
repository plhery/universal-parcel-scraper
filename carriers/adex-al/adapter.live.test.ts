import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ADEx live retrieval', () => {
  it.skipIf(!process.env.ADEX_AL_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ADEX_AL_TRACKING_NUMBER!, carrier: 'adex-al' });
    expect(answer).toMatchObject({ carrier: 'adex-al', source: 'adex-al' });
    expect(answer.attempts[0]).toMatchObject({ source: 'adex-al', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.ADEX_AL_UNKNOWN_NUMBER ?? '98765432101234' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
