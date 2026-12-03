import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Spediamo live retrieval', () => {
  it.skipIf(!process.env.SPEDIAMO_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SPEDIAMO_TRACKING_NUMBER!, carrier: 'spediamo' });
    expect(answer).toMatchObject({ carrier: 'spediamo', source: 'spediamo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'spediamo', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.SPEDIAMO_UNKNOWN_NUMBER ?? 'A000-000-000-001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
