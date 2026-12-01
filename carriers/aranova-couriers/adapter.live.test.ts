import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// No public Aranova Couriers waybill is known: one is given outside the repository.
const positive = process.env.ARANOVA_COURIERS_TRACKING_NUMBER;
const tracker = adapter({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });

describe('Aranova Couriers live retrieval', () => {
  it.skipIf(!positive)('reads the public tracking history', async () => {
    expect((await tracker.track({ number: positive! })).events?.length).toBeGreaterThan(0);
  }, 20_000);
  it('reports a missing shipment', async () => {
    await expect(tracker.track({ number: process.env.ARANOVA_COURIERS_UNKNOWN_NUMBER ?? 'ZQXTEST0017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 20_000);
});
