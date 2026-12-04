import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A made-up number, which the tracker answers as not found, unless another is given.
const UNKNOWN = process.env.XP_COURIER_UNKNOWN_NUMBER ?? 'XP0000000001';

describe('XP Courier live retrieval', () => {
  it.skipIf(!process.env.XP_COURIER_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.XP_COURIER_TRACKING_NUMBER!, carrier: 'xp-courier' });
    expect(answer).toMatchObject({ carrier: 'xp-courier', source: 'xp-courier' });
    expect(answer.attempts[0]).toMatchObject({ source: 'xp-courier', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
