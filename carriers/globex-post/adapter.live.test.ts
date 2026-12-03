import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Globex Post live retrieval', () => {
  it.skipIf(!process.env.GLOBEX_POST_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GLOBEX_POST_TRACKING_NUMBER!, carrier: 'globex-post' });
    expect(answer).toMatchObject({ carrier: 'globex-post', source: 'globex-post' });
    expect(answer.attempts[0]).toMatchObject({ source: 'globex-post', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.GLOBEX_POST_UNKNOWN_NUMBER ?? 'GPZZ0000000000017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
