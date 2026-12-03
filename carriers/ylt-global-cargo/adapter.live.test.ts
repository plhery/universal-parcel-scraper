import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('YLT Global Cargo live retrieval', () => {
  it.skipIf(!process.env.YLT_GLOBAL_CARGO_TRACKING_NUMBER)('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.YLT_GLOBAL_CARGO_TRACKING_NUMBER!, carrier: 'ylt-global-cargo' });
    expect(answer).toMatchObject({ carrier: 'ylt-global-cargo', source: 'ylt-global-cargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ylt-global-cargo', kind: 'ok' });
  }, 45_000);

  it.skipIf(!process.env.YLT_GLOBAL_CARGO_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.YLT_GLOBAL_CARGO_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
