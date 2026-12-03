import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Horche Global live retrieval', () => {
  it.skipIf(!process.env.HORCHE_GLOBAL_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HORCHE_GLOBAL_TRACKING_NUMBER!, carrier: 'horche-global' });
    expect(answer).toMatchObject({ carrier: 'horche-global', source: 'horche-global' });
    expect(answer.attempts[0]).toMatchObject({ source: 'horche-global', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every row keeps its wall clock, the tracker stating no zone; an instant deduced for it says how and is not ahead of the lookup.
    expect(answer.result.events.every((event) => event.description && event.local_time
      && (!event.time || (event.time_zone_basis && Date.parse(event.time) <= Date.now())))).toBe(true);
  });

  it('reads the tracker’s own example, which it holds no order for, as not found', async () => {
    await expect(direct().track({ number: process.env.HORCHE_GLOBAL_UNKNOWN_NUMBER ?? 'HRC000000000000' })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
