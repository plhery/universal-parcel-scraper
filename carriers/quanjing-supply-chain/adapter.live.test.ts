import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Quanjing Supply Chain live retrieval', () => {
  it.skipIf(!process.env.QUANJING_SUPPLY_CHAIN_TRACKING_NUMBER)('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.QUANJING_SUPPLY_CHAIN_TRACKING_NUMBER!, carrier: 'quanjing-supply-chain' });
    expect(answer).toMatchObject({ carrier: 'quanjing-supply-chain', source: 'quanjing-supply-chain' });
    expect(answer.attempts[0]).toMatchObject({ source: 'quanjing-supply-chain', kind: 'ok' });
  }, 45_000);

  it.skipIf(!process.env.QUANJING_SUPPLY_CHAIN_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.QUANJING_SUPPLY_CHAIN_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
