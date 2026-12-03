import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BlueSky Parcel live retrieval', () => {
  it.skipIf(!process.env.BLUESKY_PARCEL_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.BLUESKY_PARCEL_TRACKING_NUMBER!, carrier: 'bluesky-parcel' });
    expect(answer).toMatchObject({ carrier: 'bluesky-parcel', source: 'bluesky-parcel' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bluesky-parcel', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const number = process.env.BLUESKY_PARCEL_UNKNOWN_NUMBER ?? `BSZZ${String(Date.now()).slice(-10)}`;
    await expect(direct().track({ number }, { budgetMs: 25_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
