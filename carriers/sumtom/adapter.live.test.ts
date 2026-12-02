import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Sumtom live retrieval', () => {
  it.skipIf(!process.env.SUMTOM_TRACKING_NUMBER)('retrieves the parcel history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SUMTOM_TRACKING_NUMBER!, carrier: 'sumtom' });
    expect(answer).toMatchObject({ carrier: 'sumtom', source: 'sumtom' });
    expect(answer.attempts[0]).toMatchObject({ source: 'sumtom', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SUMTOM_UNKNOWN_NUMBER ?? 'ZQ9900000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
