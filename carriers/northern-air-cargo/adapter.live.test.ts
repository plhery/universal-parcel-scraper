import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Northern Air Cargo live retrieval', () => {
  it.skipIf(!process.env.NORTHERN_AIR_CARGO_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.NORTHERN_AIR_CARGO_TRACKING_NUMBER!, carrier: 'northern-air-cargo' });
    expect(answer).toMatchObject({ carrier: 'northern-air-cargo', source: 'northern-air-cargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'northern-air-cargo', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.NORTHERN_AIR_CARGO_UNKNOWN_NUMBER ?? '34512345675' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
