import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Posta Uganda live retrieval', () => {
  it.skipIf(!process.env.POSTA_UGANDA_TRACKING_NUMBER)('retrieves dated scans for the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.POSTA_UGANDA_TRACKING_NUMBER!, carrier: 'posta-uganda' });
    expect(answer).toMatchObject({ carrier: 'posta-uganda', source: 'posta-uganda' });
    expect(answer.attempts[0]).toMatchObject({ source: 'posta-uganda', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.provider_code && (event.time || event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.POSTA_UGANDA_UNKNOWN_NUMBER)('reads a code the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.POSTA_UGANDA_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
