import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Piggy Express live retrieval', () => {
  it.skipIf(!process.env.PIGGY_EXPRESS_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PIGGY_EXPRESS_TRACKING_NUMBER!, carrier: 'piggy-express' });
    expect(answer).toMatchObject({ carrier: 'piggy-express', source: 'piggy-express' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.PIGGY_EXPRESS_UNKNOWN_NUMBER ?? 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
