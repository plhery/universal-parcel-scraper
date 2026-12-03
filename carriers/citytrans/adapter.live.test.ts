import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Citytrans live retrieval', () => {
  it.skipIf(!process.env.CITYTRANS_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CITYTRANS_TRACKING_NUMBER!, carrier: 'citytrans' });
    expect(answer).toMatchObject({ carrier: 'citytrans', source: 'citytrans' });
    expect(answer.attempts[0]).toMatchObject({ source: 'citytrans', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.CITYTRANS_UNKNOWN_NUMBER ?? 'CT0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
