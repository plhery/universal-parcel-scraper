import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ziegler live retrieval', () => {
  it.skipIf(!process.env.ZIEGLER_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ZIEGLER_TRACKING_NUMBER!, carrier: 'ziegler' });
    expect(answer).toMatchObject({ carrier: 'ziegler', source: 'ziegler' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ziegler', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.ZIEGLER_UNKNOWN_NUMBER ?? '0000000000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
