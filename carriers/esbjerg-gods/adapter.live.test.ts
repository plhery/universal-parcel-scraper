import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Esbjerg Gods live retrieval', () => {
  it.skipIf(!process.env.ESBJERG_GODS_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ESBJERG_GODS_TRACKING_NUMBER!, carrier: 'esbjerg-gods' });
    expect(answer).toMatchObject({ carrier: 'esbjerg-gods', source: 'esbjerg-gods' });
    expect(answer.attempts[0]).toMatchObject({ source: 'esbjerg-gods', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 60_000);

  it('reads an unknown number as not found at both companies', async () => {
    await expect(direct().track({ number: process.env.ESBJERG_GODS_UNKNOWN_NUMBER ?? '99000000017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
