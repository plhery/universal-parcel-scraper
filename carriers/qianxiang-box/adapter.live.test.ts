import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qianxiang Box live retrieval', () => {
  it.skipIf(!process.env.QIANXIANG_BOX_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.QIANXIANG_BOX_TRACKING_NUMBER!, carrier: 'qianxiang-box' });
    expect(answer).toMatchObject({ carrier: 'qianxiang-box', source: 'qianxiang-box' });
    expect(answer.attempts[0]).toMatchObject({ source: 'qianxiang-box', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.QIANXIANG_BOX_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.QIANXIANG_BOX_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
