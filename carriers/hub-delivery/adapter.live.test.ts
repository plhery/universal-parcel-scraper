import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HUB Delivery live retrieval', () => {
  it.skipIf(!process.env.HUB_DELIVERY_TRACKING_NUMBER)('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HUB_DELIVERY_TRACKING_NUMBER!, carrier: 'hub-delivery' });
    expect(answer).toMatchObject({ carrier: 'hub-delivery', source: 'hub-delivery' });
    expect(answer.attempts[0]).toMatchObject({ source: 'hub-delivery', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.HUB_DELIVERY_UNKNOWN_NUMBER ?? 'HUBZZ0000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
