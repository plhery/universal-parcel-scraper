import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SpedireComodo live retrieval', () => {
  it.skipIf(!process.env.SPEDIRECOMODO_TRACKING_NUMBER)('retrieves the rows of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SPEDIRECOMODO_TRACKING_NUMBER!, carrier: 'spedirecomodo' });
    expect(answer).toMatchObject({ carrier: 'spedirecomodo', source: 'spedirecomodo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'spedirecomodo', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(String(event.local_time)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    }
  }, 45_000);

  it.skipIf(!process.env.SPEDIRECOMODO_UNKNOWN_NUMBER)('says an order the site names as not found is not found', async () => {
    await expect(direct().track({ number: process.env.SPEDIRECOMODO_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
