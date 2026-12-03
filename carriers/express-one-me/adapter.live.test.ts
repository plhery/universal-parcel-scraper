import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Express One Montenegro live retrieval', () => {
  it.skipIf(!process.env.EXPRESS_ONE_ME_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.EXPRESS_ONE_ME_TRACKING_NUMBER!, carrier: 'express-one-me' });
    expect(answer).toMatchObject({ carrier: 'express-one-me', source: 'express-one-me' });
    expect(answer.attempts[0]).toMatchObject({ source: 'express-one-me', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.EXPRESS_ONE_ME_UNKNOWN_NUMBER ?? '49900198765432' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
