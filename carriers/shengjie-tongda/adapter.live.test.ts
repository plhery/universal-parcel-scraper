import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Shengjie Tongda International Logistics live retrieval', () => {
  it.skipIf(!process.env.SHENGJIE_TONGDA_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SHENGJIE_TONGDA_TRACKING_NUMBER!, carrier: 'shengjie-tongda' });
    expect(answer).toMatchObject({ carrier: 'shengjie-tongda', source: 'shengjie-tongda' });
    expect(answer.attempts[0]).toMatchObject({ source: 'shengjie-tongda', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.SHENGJIE_TONGDA_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.SHENGJIE_TONGDA_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
