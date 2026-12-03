import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mail Express live retrieval', () => {
  it.skipIf(!process.env.MAIL_EXPRESS_IT_TRACKING_NUMBER)('retrieves the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MAIL_EXPRESS_IT_TRACKING_NUMBER!, carrier: 'mail-express-it' });
    expect(answer).toMatchObject({ carrier: 'mail-express-it', source: 'mail-express-it' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mail-express-it', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown ID as not found', async () => {
    await expect(direct().track({ number: process.env.MAIL_EXPRESS_IT_UNKNOWN_NUMBER ?? '98765432109876' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
