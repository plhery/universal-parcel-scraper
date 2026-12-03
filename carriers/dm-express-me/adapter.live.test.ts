import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DM Express live retrieval', () => {
  it.skipIf(!process.env.DM_EXPRESS_ME_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DM_EXPRESS_ME_TRACKING_NUMBER!, carrier: 'dm-express-me' });
    expect(answer).toMatchObject({ carrier: 'dm-express-me', source: 'dm-express-me' });
    expect(answer.attempts[0]).toMatchObject({ source: 'dm-express-me', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.DM_EXPRESS_ME_UNKNOWN_NUMBER ?? 'EDZZ00ZZ00' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
