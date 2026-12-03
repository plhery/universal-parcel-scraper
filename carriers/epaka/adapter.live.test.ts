import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('epaka.pl live retrieval', () => {
  it.skipIf(!process.env.EPAKA_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.EPAKA_TRACKING_NUMBER!, carrier: 'epaka' });
    expect(answer).toMatchObject({ carrier: 'epaka', source: 'epaka' });
    expect(answer.attempts[0]).toMatchObject({ source: 'epaka', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.EPAKA_UNKNOWN_NUMBER ?? 'EPZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
