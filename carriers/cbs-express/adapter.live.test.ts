import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CBS Express live retrieval', () => {
  it.skipIf(!process.env.CBS_EXPRESS_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CBS_EXPRESS_TRACKING_NUMBER!, carrier: 'cbs-express' });
    expect(answer).toMatchObject({ carrier: 'cbs-express', source: 'cbs-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'cbs-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.CBS_EXPRESS_UNKNOWN_NUMBER)('leaves an unknown number inconclusive', async () => {
    await expect(direct().track({ number: process.env.CBS_EXPRESS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'indeterminate' });
  }, 30_000);
});
