import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Specialized Freight Carriers live retrieval', () => {
  it.skipIf(!process.env.SPECIALIZED_FREIGHT_CARRIERS_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SPECIALIZED_FREIGHT_CARRIERS_TRACKING_NUMBER!, carrier: 'specialized-freight-carriers' });
    expect(answer).toMatchObject({ carrier: 'specialized-freight-carriers', source: 'specialized-freight-carriers' });
    expect(answer.attempts[0]).toMatchObject({ source: 'specialized-freight-carriers', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.SPECIALIZED_FREIGHT_CARRIERS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.SPECIALIZED_FREIGHT_CARRIERS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
