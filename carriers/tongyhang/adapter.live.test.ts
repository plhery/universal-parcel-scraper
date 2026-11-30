import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tongyhang live retrieval', () => {
  it.skipIf(!process.env.TONGYHANG_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TONGYHANG_TRACKING_NUMBER!, carrier: 'tongyhang' });
    expect(answer).toMatchObject({ carrier: 'tongyhang', source: 'tongyhang' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tongyhang', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Rows keep their wall clocks; an instant deduced for one says how its zone was chosen.
    expect(answer.result.events.every((event) => event.description && event.local_time && (!event.time || event.time_zone_basis))).toBe(true);
  });

  it.skipIf(!process.env.TONGYHANG_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.TONGYHANG_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
