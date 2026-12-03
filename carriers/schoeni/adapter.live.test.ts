import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Schöni Transport live retrieval', () => {
  it.skipIf(!process.env.SCHOENI_TRACKING_NUMBER)('retrieves the history of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SCHOENI_TRACKING_NUMBER!, carrier: 'schoeni' });
    expect(answer).toMatchObject({ carrier: 'schoeni', source: 'schoeni' });
    expect(answer.attempts[0]).toMatchObject({ source: 'schoeni', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown ID as not found', async () => {
    await expect(direct().track({ number: process.env.SCHOENI_UNKNOWN_NUMBER ?? '99999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
