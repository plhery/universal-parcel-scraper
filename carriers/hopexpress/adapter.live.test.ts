import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hopexpress live retrieval', () => {
  it.skipIf(!process.env.HOPEXPRESS_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HOPEXPRESS_TRACKING_NUMBER!, carrier: 'hopexpress' });
    expect(answer).toMatchObject({ carrier: 'hopexpress', source: 'hopexpress' });
    expect(answer.attempts[0]).toMatchObject({ source: 'hopexpress', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.HOPEXPRESS_UNKNOWN_NUMBER ?? 'CE9876543210' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
