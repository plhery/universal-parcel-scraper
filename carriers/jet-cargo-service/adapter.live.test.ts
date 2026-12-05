import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A made-up order number the service holds nothing under, unless another is given.
const UNKNOWN = process.env.JET_CARGO_SERVICE_UNKNOWN_NUMBER ?? 'TEST0000000199';

describe('Jet Cargo Service live retrieval', () => {
  it.skipIf(!process.env.JET_CARGO_SERVICE_TRACKING_NUMBER)('retrieves the history of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.JET_CARGO_SERVICE_TRACKING_NUMBER!, carrier: 'jet-cargo-service' });
    expect(answer).toMatchObject({ carrier: 'jet-cargo-service', source: 'jet-cargo-service' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jet-cargo-service', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
