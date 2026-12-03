import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Somali Post live retrieval', () => {
  it.skipIf(!process.env.SOMALI_POST_TRACKING_NUMBER)('retrieves dated scans for the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SOMALI_POST_TRACKING_NUMBER!, carrier: 'somali-post' });
    expect(answer).toMatchObject({ carrier: 'somali-post', source: 'somali-post' });
    expect(answer.attempts[0]).toMatchObject({ source: 'somali-post', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.SOMALI_POST_UNKNOWN_NUMBER)('reads a code the tracker does not hold as inconclusive', async () => {
    await expect(direct().track({ number: process.env.SOMALI_POST_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 30_000);
});
