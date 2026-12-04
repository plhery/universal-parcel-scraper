import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('NewPackets live retrieval', () => {
  it.skipIf(!process.env.NEWPACKETS_TRACKING_NUMBER)('retrieves the parcel history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.NEWPACKETS_TRACKING_NUMBER!, carrier: 'newpackets' });
    expect(answer).toMatchObject({ carrier: 'newpackets', source: 'newpackets' });
    expect(answer.attempts[0]).toMatchObject({ source: 'newpackets', kind: 'ok' });
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.NEWPACKETS_UNKNOWN_NUMBER ?? 'NP2099000000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
