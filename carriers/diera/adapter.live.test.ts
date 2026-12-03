import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DIERA live retrieval', () => {
  it.skipIf(!process.env.DIERA_TRACKING_NUMBER)('retrieves the status of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DIERA_TRACKING_NUMBER!, carrier: 'diera' });
    expect(answer).toMatchObject({ carrier: 'diera', source: 'diera' });
    expect(answer.attempts[0]).toMatchObject({ source: 'diera', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.DIERA_UNKNOWN_NUMBER ?? 'DIE0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
