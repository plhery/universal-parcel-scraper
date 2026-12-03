import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Sharf live retrieval', () => {
  it.skipIf(!process.env.SHARF_TRACKING_NUMBER)('retrieves the history of the requested guide with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SHARF_TRACKING_NUMBER!, carrier: 'sharf' });
    expect(answer).toMatchObject({ carrier: 'sharf', source: 'sharf' });
    expect(answer.attempts[0]).toMatchObject({ source: 'sharf', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown guide as not found', async () => {
    await expect(direct().track({ number: process.env.SHARF_UNKNOWN_NUMBER ?? 'SHZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
