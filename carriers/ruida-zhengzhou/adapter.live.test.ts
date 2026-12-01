import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Zhengzhou Ruida International Freight live retrieval', () => {
  it.skipIf(!process.env.RUIDA_ZHENGZHOU_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.RUIDA_ZHENGZHOU_TRACKING_NUMBER!, carrier: 'ruida-zhengzhou' });
    expect(answer).toMatchObject({ carrier: 'ruida-zhengzhou', source: 'ruida-zhengzhou' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ruida-zhengzhou', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.RUIDA_ZHENGZHOU_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.RUIDA_ZHENGZHOU_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
