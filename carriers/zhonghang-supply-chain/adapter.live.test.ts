import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Zhonghang Supply Chain live retrieval', () => {
  it.skipIf(!process.env.ZHONGHANG_SUPPLY_CHAIN_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ZHONGHANG_SUPPLY_CHAIN_TRACKING_NUMBER!, carrier: 'zhonghang-supply-chain' });
    expect(answer).toMatchObject({ carrier: 'zhonghang-supply-chain', source: 'zhonghang-supply-chain' });
    expect(answer.attempts[0]).toMatchObject({ source: 'zhonghang-supply-chain', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.ZHONGHANG_SUPPLY_CHAIN_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.ZHONGHANG_SUPPLY_CHAIN_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
