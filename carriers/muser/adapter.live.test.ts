import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Muser live retrieval', () => {
  it.skipIf(!process.env.MUSER_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MUSER_TRACKING_NUMBER!, carrier: 'muser' });
    expect(answer).toMatchObject({ carrier: 'muser', source: 'muser' });
    expect(answer.attempts[0]).toMatchObject({ source: 'muser', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Muser's own steps are instants on China's clock; the delivering network's scans keep their wall clock, which the tracker dates by its place.
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(event.local_time ?? event.time).toMatch(event.local_time ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
    }
  }, 45_000);

  it.skipIf(!process.env.MUSER_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MUSER_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
