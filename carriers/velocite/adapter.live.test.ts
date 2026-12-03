import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Vélocité live retrieval', () => {
  it.skipIf(!process.env.VELOCITE_TRACKING_NUMBER)('retrieves the status of the requested job with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.VELOCITE_TRACKING_NUMBER!, carrier: 'velocite' });
    expect(answer).toMatchObject({ carrier: 'velocite', source: 'velocite' });
    expect(answer.attempts[0]).toMatchObject({ source: 'velocite', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.VELOCITE_UNKNOWN_NUMBER ?? '999-9999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
