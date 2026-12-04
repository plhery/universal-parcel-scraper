import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tracopa live retrieval', () => {
  it.skipIf(!process.env.TRACOPA_TRACKING_NUMBER)('retrieves the history of the requested guía with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TRACOPA_TRACKING_NUMBER!, carrier: 'tracopa' });
    expect(answer).toMatchObject({ carrier: 'tracopa', source: 'tracopa' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tracopa', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  // Tracopa's guías are short serial numbers, so an invented short one can be someone's: this one is far longer.
  it('reads an unknown guía as not found', async () => {
    await expect(direct().track({ number: process.env.TRACOPA_UNKNOWN_NUMBER ?? '999999999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
