import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Worldnet International live retrieval', () => {
  it.skipIf(!process.env.WORLDNET_TRACKING_NUMBER)('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.WORLDNET_TRACKING_NUMBER!, carrier: 'worldnet' });
    expect(answer).toMatchObject({ carrier: 'worldnet', source: 'worldnet' });
    expect(answer.attempts[0]).toMatchObject({ source: 'worldnet', kind: 'ok' });
  }, 45_000);

  it.skipIf(!process.env.WORLDNET_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.WORLDNET_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
