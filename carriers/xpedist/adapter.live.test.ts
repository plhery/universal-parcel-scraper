import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Xpedist live retrieval', () => {
  it.skipIf(!process.env.XPEDIST_TRACKING_NUMBER)('retrieves the history of the requested AWB with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.XPEDIST_TRACKING_NUMBER!, carrier: 'xpedist' });
    expect(answer).toMatchObject({ carrier: 'xpedist', source: 'xpedist' });
    expect(answer.attempts[0]).toMatchObject({ source: 'xpedist', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown AWB as not found', async () => {
    await expect(direct().track({ number: process.env.XPEDIST_UNKNOWN_NUMBER ?? 'XPDZZZZ00001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
