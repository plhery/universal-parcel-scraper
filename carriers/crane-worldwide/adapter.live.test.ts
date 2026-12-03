import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Crane Worldwide live retrieval', () => {
  it.skipIf(!process.env.CRANE_WORLDWIDE_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CRANE_WORLDWIDE_TRACKING_NUMBER!, carrier: 'crane-worldwide' });
    expect(answer).toMatchObject({ carrier: 'crane-worldwide', source: 'crane-worldwide' });
    expect(answer.attempts[0]).toMatchObject({ source: 'crane-worldwide', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.CRANE_WORLDWIDE_UNKNOWN_NUMBER ?? 'CWLX12345678' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
