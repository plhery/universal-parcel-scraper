import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('VDtrack live retrieval', () => {
  it.skipIf(!process.env.VDTRACK_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.VDTRACK_TRACKING_NUMBER!, carrier: 'vdtrack' });
    expect(answer).toMatchObject({ carrier: 'vdtrack', source: 'vdtrack' });
    expect(answer.attempts[0]).toMatchObject({ source: 'vdtrack', kind: 'ok' });
    const { events } = answer.result;
    expect(events.length).toBeGreaterThan(0);
    // Wall clocks, dated by their place where it names one, and the shipper's hand-over by its day.
    expect(events.every((event) => event.description && event.local_time && (!event.time || event.time_zone_basis))).toBe(true);
  });

  it('reads a made-up number as not found', async () => {
    await expect(direct().track({ number: 'VD100000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
