import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Letong Cross-Border Supply Chain live retrieval', () => {
  it.skipIf(!process.env.LETONG_CROSS_BORDER_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.LETONG_CROSS_BORDER_TRACKING_NUMBER!, carrier: 'letong-cross-border' });
    expect(answer).toMatchObject({ carrier: 'letong-cross-border', source: 'letong-cross-border' });
    expect(answer.attempts[0]).toMatchObject({ source: 'letong-cross-border', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.LETONG_CROSS_BORDER_UNKNOWN_NUMBER)('leaves an unknown number inconclusive', async () => {
    await expect(direct().track({ number: process.env.LETONG_CROSS_BORDER_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'indeterminate' });
  }, 30_000);
});
