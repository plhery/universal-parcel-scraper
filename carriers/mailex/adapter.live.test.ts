import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mailex live retrieval', () => {
  it.skipIf(!process.env.MAILEX_TRACKING_NUMBER)('hands the requested waybill to Korea Post', async () => {
    await expect(direct().track({ number: process.env.MAILEX_TRACKING_NUMBER! }))
      .rejects.toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'korea-post', deliveryTrackingNumber: expect.any(String) });
  }, 30_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.MAILEX_UNKNOWN_NUMBER ?? '20110000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
