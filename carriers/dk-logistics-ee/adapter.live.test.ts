import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DK Logistics live retrieval', () => {
  it.skipIf(!process.env.DK_LOGISTICS_EE_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DK_LOGISTICS_EE_TRACKING_NUMBER!, carrier: 'dk-logistics-ee' });
    expect(answer).toMatchObject({ carrier: 'dk-logistics-ee', source: 'dk-logistics-ee' });
    expect(answer.attempts[0]).toMatchObject({ source: 'dk-logistics-ee', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.DK_LOGISTICS_EE_UNKNOWN_NUMBER ?? 'EE987654321098' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
