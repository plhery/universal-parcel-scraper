import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Taiwan Pelican Express live retrieval', () => {
  it.skipIf(!process.env.PELICAN_EXPRESS_TRACKING_NUMBER)('retrieves the history of the requested waybill', async () => {
    const result = await direct().track({ number: process.env.PELICAN_EXPRESS_TRACKING_NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.PELICAN_EXPRESS_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.PELICAN_EXPRESS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
