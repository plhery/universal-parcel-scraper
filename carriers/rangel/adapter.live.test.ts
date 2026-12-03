import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Rangel live retrieval', () => {
  it.skipIf(!process.env.RANGEL_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.RANGEL_TRACKING_NUMBER!, carrier: 'rangel' });
    expect(answer).toMatchObject({ carrier: 'rangel', source: 'rangel' });
    expect(answer.attempts[0]).toMatchObject({ source: 'rangel', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.RANGEL_UNKNOWN_NUMBER ?? 'ZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);

  it.skipIf(!process.env.RANGEL_FEDEX_NUMBER)('hands a FedEx number to FedEx', async () => {
    await expect(direct().track({ number: process.env.RANGEL_FEDEX_NUMBER! })).rejects.toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'fedex' });
  }, 30_000);
});
