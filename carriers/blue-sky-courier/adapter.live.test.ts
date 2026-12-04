import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Blue Sky Courier live retrieval', () => {
  it.skipIf(!process.env.BLUE_SKY_COURIER_TRACKING_NUMBER)('retrieves the requested docket with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.BLUE_SKY_COURIER_TRACKING_NUMBER!, carrier: 'blue-sky-courier' });
    expect(answer).toMatchObject({ carrier: 'blue-sky-courier', source: 'blue-sky-courier' });
    expect(answer.attempts[0]).toMatchObject({ source: 'blue-sky-courier', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.BLUE_SKY_COURIER_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.BLUE_SKY_COURIER_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
