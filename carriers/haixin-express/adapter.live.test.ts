import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Haixin Express live retrieval', () => {
  it.skipIf(!process.env.HAIXIN_EXPRESS_TRACKING_NUMBER)('retrieves the parcel history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HAIXIN_EXPRESS_TRACKING_NUMBER!, carrier: 'haixin-express' });
    expect(answer).toMatchObject({ carrier: 'haixin-express', source: 'haixin-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'haixin-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.HAIXIN_EXPRESS_UNKNOWN_NUMBER ?? 'HXYT9900000025';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
