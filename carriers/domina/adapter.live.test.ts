import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Domina live retrieval', () => {
  it.skipIf(!process.env.DOMINA_TRACKING_NUMBER)('retrieves the history of the requested guía with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DOMINA_TRACKING_NUMBER!, carrier: 'domina' });
    expect(answer).toMatchObject({ carrier: 'domina', source: 'domina' });
    expect(answer.attempts[0]).toMatchObject({ source: 'domina', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown guía as not found', async () => {
    await expect(direct().track({ number: process.env.DOMINA_UNKNOWN_NUMBER ?? '99000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
