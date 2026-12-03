import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jinlian International Logistics live retrieval', () => {
  it.skipIf(!process.env.JINLIAN_INTERNATIONAL_TRACKING_NUMBER)('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.JINLIAN_INTERNATIONAL_TRACKING_NUMBER!, carrier: 'jinlian-international' });
    expect(answer).toMatchObject({ carrier: 'jinlian-international', source: 'jinlian-international' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jinlian-international', kind: 'ok' });
  }, 45_000);

  it.skipIf(!process.env.JINLIAN_INTERNATIONAL_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.JINLIAN_INTERNATIONAL_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
