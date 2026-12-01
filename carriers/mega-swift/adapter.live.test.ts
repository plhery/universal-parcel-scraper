import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Mega Swift live retrieval', () => {
  it.skipIf(!process.env.MEGA_SWIFT_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MEGA_SWIFT_TRACKING_NUMBER!, carrier: 'mega-swift' });
    expect(answer).toMatchObject({ carrier: 'mega-swift', source: 'mega-swift' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mega-swift', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.MEGA_SWIFT_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MEGA_SWIFT_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
