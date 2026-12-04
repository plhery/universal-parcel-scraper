import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DPS Logistics live retrieval', () => {
  it.skipIf(!process.env.DPS_LOGISTICS_TRACKING_NUMBER)('retrieves the order history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DPS_LOGISTICS_TRACKING_NUMBER!, carrier: 'dps-logistics' });
    expect(answer).toMatchObject({ carrier: 'dps-logistics', source: 'dps-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'dps-logistics', kind: 'ok' });
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.DPS_LOGISTICS_UNKNOWN_NUMBER ?? 'DPSZZ9900000001';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
