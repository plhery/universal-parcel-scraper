import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pallex Italia live retrieval', () => {
  it.skipIf(!process.env.PALLEX_IT_TRACKING_NUMBER)('retrieves the history of the requested consignment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PALLEX_IT_TRACKING_NUMBER!, carrier: 'pallex-it' });
    expect(answer).toMatchObject({ carrier: 'pallex-it', source: 'pallex-it' });
    expect(answer.attempts[0]).toMatchObject({ source: 'pallex-it', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.PALLEX_IT_UNKNOWN_NUMBER ?? 'IT0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
