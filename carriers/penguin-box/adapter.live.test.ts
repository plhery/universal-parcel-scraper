import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Penguin Box live retrieval', () => {
  it.skipIf(!process.env.PENGUIN_BOX_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PENGUIN_BOX_TRACKING_NUMBER!, carrier: 'penguin-box' });
    expect(answer).toMatchObject({ carrier: 'penguin-box', source: 'penguin-box' });
    expect(answer.attempts[0]).toMatchObject({ source: 'penguin-box', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown shipment ID as not found', async () => {
    await expect(direct().track({ number: process.env.PENGUIN_BOX_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
