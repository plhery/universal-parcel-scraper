import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Spectran live retrieval', () => {
  it.skipIf(!process.env.SPECTRAN_TRACKING_NUMBER)('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SPECTRAN_TRACKING_NUMBER!, carrier: 'spectran' });
    expect(answer).toMatchObject({ carrier: 'spectran', source: 'spectran' });
    expect(answer.attempts[0]).toMatchObject({ source: 'spectran', kind: 'ok' });
    expect(answer.result.provider_code).toMatch(/^[a-z_]+$/);
  }, 45_000);

  it.skipIf(!process.env.SPECTRAN_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.SPECTRAN_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
