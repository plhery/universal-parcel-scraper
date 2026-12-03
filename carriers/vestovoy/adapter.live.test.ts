import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Vestovoy live retrieval', () => {
  it.skipIf(!process.env.VESTOVOY_TRACKING_NUMBER)('retrieves the history of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.VESTOVOY_TRACKING_NUMBER!, carrier: 'vestovoy' });
    expect(answer).toMatchObject({ carrier: 'vestovoy', source: 'vestovoy' });
    expect(answer.attempts[0]).toMatchObject({ source: 'vestovoy', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.VESTOVOY_UNKNOWN_NUMBER ?? 'ZZZ 9900000000017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
