import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('deliver-e live retrieval', () => {
  it.skipIf(!process.env.DELIVER_E_TRACKING_NUMBER)('retrieves the history of the requested air waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DELIVER_E_TRACKING_NUMBER!, carrier: 'deliver-e' });
    expect(answer).toMatchObject({ carrier: 'deliver-e', source: 'deliver-e' });
    expect(answer.attempts[0]).toMatchObject({ source: 'deliver-e', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unused air waybill as not found', async () => {
    await expect(direct().track({ number: process.env.DELIVER_E_UNKNOWN_NUMBER ?? 'ZZZ00000000' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
