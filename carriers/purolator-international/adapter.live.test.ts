import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A made-up number the service holds nothing under, unless another is given.
const UNKNOWN = process.env.PUROLATOR_INTERNATIONAL_UNKNOWN_NUMBER ?? '4012345678901234';

describe('Purolator International live retrieval', () => {
  it.skipIf(!process.env.PUROLATOR_INTERNATIONAL_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PUROLATOR_INTERNATIONAL_TRACKING_NUMBER!, carrier: 'purolator-international' });
    expect(answer).toMatchObject({ carrier: 'purolator-international', source: 'purolator-international' });
    expect(answer.attempts[0]).toMatchObject({ source: 'purolator-international', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
