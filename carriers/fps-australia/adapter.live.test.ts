import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('FPS Australia live retrieval', () => {
  it.skipIf(!process.env.FPS_AUSTRALIA_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.FPS_AUSTRALIA_TRACKING_NUMBER!, carrier: 'fps-australia' });
    expect(answer).toMatchObject({ carrier: 'fps-australia', source: 'fps-australia' });
    expect(answer.attempts[0]).toMatchObject({ source: 'fps-australia', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.FPS_AUSTRALIA_UNKNOWN_NUMBER)('reads an unknown reference as not found', async () => {
    await expect(direct().track({ number: process.env.FPS_AUSTRALIA_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
