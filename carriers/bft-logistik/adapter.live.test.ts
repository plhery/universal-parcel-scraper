import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BFT Logistik live retrieval', () => {
  it.skipIf(!process.env.BFT_LOGISTIK_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.BFT_LOGISTIK_TRACKING_NUMBER!, carrier: 'bft-logistik' });
    expect(answer).toMatchObject({ carrier: 'bft-logistik', source: 'bft-logistik' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bft-logistik', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown shipment id as not found', async () => {
    await expect(direct().track({ number: process.env.BFT_LOGISTIK_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
