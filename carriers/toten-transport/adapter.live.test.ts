import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Toten Transport live retrieval', () => {
  it.skipIf(!process.env.TOTEN_TRANSPORT_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TOTEN_TRANSPORT_TRACKING_NUMBER!, carrier: 'toten-transport' });
    expect(answer).toMatchObject({ carrier: 'toten-transport', source: 'toten-transport' });
    expect(answer.attempts[0]).toMatchObject({ source: 'toten-transport', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.TOTEN_TRANSPORT_UNKNOWN_NUMBER ?? '70999999999999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
