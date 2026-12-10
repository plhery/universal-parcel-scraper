import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SkyWorld Air Cargo live retrieval', () => {
  it.skipIf(!process.env.SKYWORLD_AIR_CARGO_TRACKING_NUMBER)('retrieves the requested air waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SKYWORLD_AIR_CARGO_TRACKING_NUMBER!, carrier: 'skyworld-air-cargo' });
    expect(answer).toMatchObject({ carrier: 'skyworld-air-cargo', source: 'skyworld-air-cargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'skyworld-air-cargo', kind: 'ok' });
  }, 45_000);

  it.skipIf(!process.env.SKYWORLD_AIR_CARGO_UNKNOWN_NUMBER)('reads an unknown air waybill as not found', async () => {
    await expect(direct().track({ number: process.env.SKYWORLD_AIR_CARGO_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
