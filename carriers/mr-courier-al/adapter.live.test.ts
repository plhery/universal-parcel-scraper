import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mr. Courier live retrieval', () => {
  it.skipIf(!process.env.MR_COURIER_AL_TRACKING_NUMBER)('retrieves the history of the requested code with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MR_COURIER_AL_TRACKING_NUMBER!, carrier: 'mr-courier-al' });
    expect(answer).toMatchObject({ carrier: 'mr-courier-al', source: 'mr-courier-al' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mr-courier-al', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.MR_COURIER_AL_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
