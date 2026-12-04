import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Nord Wheel live retrieval', () => {
  it.skipIf(!process.env.NORD_WHEEL_TRACKING_NUMBER)('retrieves the milestones of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.NORD_WHEEL_TRACKING_NUMBER!, carrier: 'nord-wheel' });
    expect(answer).toMatchObject({ carrier: 'nord-wheel', source: 'nord-wheel' });
    expect(answer.attempts[0]).toMatchObject({ source: 'nord-wheel', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.NORD_WHEEL_UNKNOWN_NUMBER ?? '00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
