import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = process.env.DEDICATED_DELIVERY_PROFESSIONALS_TRACKING_NUMBER;

describe('Dedicated Delivery Professionals live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the requested PRO number', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events?.length).toBeGreaterThan(0);
  }, 30_000);

  it('reads an unknown PRO number as not found', async () => {
    await expect(direct().track({ number: process.env.DEDICATED_DELIVERY_PROFESSIONALS_UNKNOWN_NUMBER ?? '999999990' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
