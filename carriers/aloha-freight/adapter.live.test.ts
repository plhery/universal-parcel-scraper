import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Aloha Freight live retrieval', () => {
  it.skipIf(!process.env.ALOHA_FREIGHT_TRACKING_NUMBER)('retrieves the milestones of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ALOHA_FREIGHT_TRACKING_NUMBER!, carrier: 'aloha-freight' });
    expect(answer).toMatchObject({ carrier: 'aloha-freight', source: 'aloha-freight' });
    expect(answer.attempts[0]).toMatchObject({ source: 'aloha-freight', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.ALOHA_FREIGHT_UNKNOWN_NUMBER ?? '99999901' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
