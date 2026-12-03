import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/;

describe('Bermuda Post Office live retrieval', () => {
  it.skipIf(!process.env.BERMUDA_POST_TRACKING_NUMBER)('retrieves dated scans for the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.BERMUDA_POST_TRACKING_NUMBER!, carrier: 'bermuda-post' });
    expect(answer).toMatchObject({ carrier: 'bermuda-post', source: 'bermuda-post' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bermuda-post', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan keeps its office's wall clock, to the minute, without an offset.
    expect(answer.result.events.every((event) => event.description && !event.time && WALL_CLOCK.test(String(event.local_time)))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.BERMUDA_POST_UNKNOWN_NUMBER)('reads a code the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.BERMUDA_POST_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
