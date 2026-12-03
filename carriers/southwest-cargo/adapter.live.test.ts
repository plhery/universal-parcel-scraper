import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Southwest Airlines Cargo live retrieval', () => {
  it.skipIf(!process.env.SOUTHWEST_CARGO_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SOUTHWEST_CARGO_TRACKING_NUMBER!, carrier: 'southwest-cargo' });
    expect(answer).toMatchObject({ carrier: 'southwest-cargo', source: 'southwest-cargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'southwest-cargo', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.SOUTHWEST_CARGO_UNKNOWN_NUMBER ?? '526-12345675' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
