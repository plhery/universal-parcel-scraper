import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Geis PL live retrieval', () => {
  it.skipIf(!process.env.GEIS_PL_TRACKING_NUMBER)('retrieves the history of the requested consignment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GEIS_PL_TRACKING_NUMBER!, carrier: 'geis-pl' });
    expect(answer).toMatchObject({ carrier: 'geis-pl', source: 'geis-pl' });
    expect(answer.attempts[0]).toMatchObject({ source: 'geis-pl', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.GEIS_PL_UNKNOWN_NUMBER ?? '9999999999901' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
