import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jinyue Freight live retrieval', () => {
  it.skipIf(!process.env.JINYUE_FREIGHT_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.JINYUE_FREIGHT_TRACKING_NUMBER!, carrier: 'jinyue-freight' });
    expect(answer).toMatchObject({ carrier: 'jinyue-freight', source: 'jinyue-freight' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jinyue-freight', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.JINYUE_FREIGHT_UNKNOWN_NUMBER ?? 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
