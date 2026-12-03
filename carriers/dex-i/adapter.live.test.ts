import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DEX-I live retrieval', () => {
  it.skipIf(!process.env.DEX_I_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DEX_I_TRACKING_NUMBER!, carrier: 'dex-i' });
    expect(answer).toMatchObject({ carrier: 'dex-i', source: 'dex-i' });
    expect(answer.attempts[0]).toMatchObject({ source: 'dex-i', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.DEX_I_UNKNOWN_NUMBER ?? 'DXZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
