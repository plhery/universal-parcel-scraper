import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Chijie Cross-border live retrieval', () => {
  it.skipIf(!process.env.CHIJIE_CROSS_BORDER_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CHIJIE_CROSS_BORDER_TRACKING_NUMBER!, carrier: 'chijie-cross-border' });
    expect(answer).toMatchObject({ carrier: 'chijie-cross-border', source: 'chijie-cross-border' });
    expect(answer.attempts[0]).toMatchObject({ source: 'chijie-cross-border', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.CHIJIE_CROSS_BORDER_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.CHIJIE_CROSS_BORDER_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
