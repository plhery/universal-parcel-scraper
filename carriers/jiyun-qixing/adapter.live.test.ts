import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jiyun Qixing International Logistics live retrieval', () => {
  it.skipIf(!process.env.JIYUN_QIXING_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.JIYUN_QIXING_TRACKING_NUMBER!, carrier: 'jiyun-qixing' });
    expect(answer).toMatchObject({ carrier: 'jiyun-qixing', source: 'jiyun-qixing' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jiyun-qixing', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.JIYUN_QIXING_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.JIYUN_QIXING_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
