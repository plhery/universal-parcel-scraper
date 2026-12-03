import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('EC Express Courier Network live retrieval', () => {
  it.skipIf(!process.env.ECN_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ECN_TRACKING_NUMBER!, carrier: 'ec-courier-network' });
    expect(answer).toMatchObject({ carrier: 'ec-courier-network', source: 'ec-courier-network' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ec-courier-network', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.ECN_UNKNOWN_NUMBER ?? 'ECN0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
