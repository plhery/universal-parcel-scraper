import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('cargo-partner live retrieval', () => {
  it.skipIf(!process.env.CARGO_PARTNER_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CARGO_PARTNER_TRACKING_NUMBER!, carrier: 'cargo-partner' });
    expect(answer).toMatchObject({ carrier: 'cargo-partner', source: 'cargo-partner' });
    expect(answer.attempts[0]).toMatchObject({ source: 'cargo-partner', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.CARGO_PARTNER_UNKNOWN_NUMBER ?? 'ZZ99000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
