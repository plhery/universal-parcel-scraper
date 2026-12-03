import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Maraton live retrieval', () => {
  it.skipIf(!process.env.MARATON_TRACKING_NUMBER)('retrieves the status of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MARATON_TRACKING_NUMBER!, carrier: 'maraton' });
    expect(answer).toMatchObject({ carrier: 'maraton', source: 'maraton' });
    expect(answer.attempts[0]).toMatchObject({ source: 'maraton', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MARATON_UNKNOWN_NUMBER ?? 'MAR0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
