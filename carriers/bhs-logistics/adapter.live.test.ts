import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BHS Logistics live retrieval', () => {
  it.skipIf(!process.env.BHS_LOGISTICS_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.BHS_LOGISTICS_TRACKING_NUMBER!, carrier: 'bhs-logistics' });
    expect(answer).toMatchObject({ carrier: 'bhs-logistics', source: 'bhs-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bhs-logistics', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown waybill number as not found', async () => {
    await expect(direct().track({ number: process.env.BHS_LOGISTICS_UNKNOWN_NUMBER ?? '9900000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
