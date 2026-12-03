import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BQC Logistics live retrieval', () => {
  it.skipIf(!process.env.BQC_LOGISTICS_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.BQC_LOGISTICS_TRACKING_NUMBER!, carrier: 'bqc-logistics' });
    expect(answer).toMatchObject({ carrier: 'bqc-logistics', source: 'bqc-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bqc-logistics', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.BQC_LOGISTICS_UNKNOWN_NUMBER ?? 'BQZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
