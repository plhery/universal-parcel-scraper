import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Moova live retrieval', () => {
  it.skipIf(!process.env.MOOVA_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MOOVA_TRACKING_NUMBER!, carrier: 'moova' });
    expect(answer).toMatchObject({ carrier: 'moova', source: 'moova' });
    expect(answer.attempts[0]).toMatchObject({ source: 'moova', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown id as not found', async () => {
    await expect(direct().track({ number: process.env.MOOVA_UNKNOWN_NUMBER ?? '00000000-0000-4000-8000-000000000001' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
