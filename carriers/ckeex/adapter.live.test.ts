import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

// A made-up number, unless one is set outside the repository.
const UNKNOWN = process.env.CKEEX_UNKNOWN_NUMBER ?? 'CK100000000001';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CkeEx live retrieval', () => {
  it.skipIf(!process.env.CKEEX_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CKEEX_TRACKING_NUMBER!, carrier: 'ckeex' });
    expect(answer).toMatchObject({ carrier: 'ckeex', source: 'ckeex' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ckeex', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
