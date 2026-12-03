import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Weixu International Logistics live retrieval', () => {
  it.skipIf(!process.env.WEIXU_INTERNATIONAL_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.WEIXU_INTERNATIONAL_TRACKING_NUMBER!, carrier: 'weixu-international' });
    expect(answer).toMatchObject({ carrier: 'weixu-international', source: 'weixu-international' });
    expect(answer.attempts[0]).toMatchObject({ source: 'weixu-international', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  });

  it.skipIf(!process.env.WEIXU_INTERNATIONAL_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.WEIXU_INTERNATIONAL_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
