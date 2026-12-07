import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const positive = process.env.VITAL_DELIVERY_SOLUTIONS_TRACKING_NUMBER;
// An invented number, unless one is given outside the repository.
const unknown = process.env.VITAL_DELIVERY_SOLUTIONS_UNKNOWN_NUMBER ?? '58316247';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Vital Delivery Solutions live retrieval', () => {
  it.skipIf(!positive)('retrieves the history of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: positive!, carrier: 'vital-delivery-solutions' });
    expect(answer).toMatchObject({ carrier: 'vital-delivery-solutions', source: 'vital-delivery-solutions' });
    expect(answer.attempts[0]).toMatchObject({ source: 'vital-delivery-solutions', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an invented number as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
