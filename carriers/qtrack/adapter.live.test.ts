import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('QTrack live retrieval', () => {
  it.skipIf(!process.env.QTRACK_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.QTRACK_TRACKING_NUMBER!, carrier: 'qtrack' });
    expect(answer).toMatchObject({ carrier: 'qtrack', source: 'qtrack' });
    expect(answer.attempts[0]).toMatchObject({ source: 'qtrack', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every event has its message and an instant with the offset the API states.
    expect(answer.result.events.every((event) => event.description && /(?:Z|[+-]\d{2}:\d{2})$/.test(String(event.time)))).toBe(true);
  }, 45_000);

  it('reads a number QTrack does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.QTRACK_UNKNOWN_NUMBER ?? 'QT0000000019' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
