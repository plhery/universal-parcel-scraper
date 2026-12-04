import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A made-up number, which the tracker answers as not found, unless another is given.
const UNKNOWN = process.env.ICC_COURIER_UNKNOWN_NUMBER ?? 'ICC0000000001';

describe('ICC Courier live retrieval', () => {
  it.skipIf(!process.env.ICC_COURIER_TRACKING_NUMBER)('retrieves the history of the requested voucher with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ICC_COURIER_TRACKING_NUMBER!, carrier: 'icc-courier-gr' });
    expect(answer).toMatchObject({ carrier: 'icc-courier-gr', source: 'icc-courier-gr' });
    expect(answer.attempts[0]).toMatchObject({ source: 'icc-courier-gr', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
