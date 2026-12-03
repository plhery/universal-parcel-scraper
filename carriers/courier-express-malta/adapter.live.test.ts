import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Courier Express Malta live retrieval', () => {
  it.skipIf(!process.env.COURIER_EXPRESS_MALTA_TRACKING_NUMBER)('retrieves the history of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({
      number: process.env.COURIER_EXPRESS_MALTA_TRACKING_NUMBER!, carrier: 'courier-express-malta' });
    expect(answer).toMatchObject({ carrier: 'courier-express-malta', source: 'courier-express-malta' });
    expect(answer.attempts[0]).toMatchObject({ source: 'courier-express-malta', kind: 'ok' });
    expect(answer.result.status).not.toBe('unknown');
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.COURIER_EXPRESS_MALTA_UNKNOWN_NUMBER ?? 'CEM0000000001' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
