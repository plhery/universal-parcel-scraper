import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Fast.Est live retrieval', () => {
  it.skipIf(!process.env.FAST_EST_TRACKING_NUMBER)('retrieves the history of the requested order', async () => {
    const result = await direct().track({ number: process.env.FAST_EST_TRACKING_NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown reference as not found on both accounts', async () => {
    await expect(direct().track({ number: process.env.FAST_EST_UNKNOWN_NUMBER ?? 'FAST9900001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
