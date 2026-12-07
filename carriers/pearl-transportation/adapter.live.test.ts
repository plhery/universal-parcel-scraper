import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const positive = process.env.PEARL_TRANSPORTATION_TRACKING_NUMBER;
// An invented number, unless one is given outside the repository.
const unknown = process.env.PEARL_TRANSPORTATION_UNKNOWN_NUMBER ?? '58316247';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pearl Transportation & Logistics live retrieval', () => {
  it.skipIf(!positive)('retrieves the history of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: positive!, carrier: 'pearl-transportation' });
    expect(answer).toMatchObject({ carrier: 'pearl-transportation', source: 'pearl-transportation' });
    expect(answer.attempts[0]).toMatchObject({ source: 'pearl-transportation', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an invented number as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
