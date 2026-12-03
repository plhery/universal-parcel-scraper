import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TAP Air Cargo live retrieval', () => {
  it.skipIf(!process.env.TAP_CARGO_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TAP_CARGO_TRACKING_NUMBER!, carrier: 'tap-cargo' });
    expect(answer).toMatchObject({ carrier: 'tap-cargo', source: 'tap-cargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tap-cargo', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.TAP_CARGO_UNKNOWN_NUMBER ?? '047-99999992' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
