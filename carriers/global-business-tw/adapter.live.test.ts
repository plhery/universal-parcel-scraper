import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Global Business live retrieval', () => {
  it.skipIf(!process.env.GLOBAL_BUSINESS_TW_TRACKING_NUMBER)('retrieves the rows of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GLOBAL_BUSINESS_TW_TRACKING_NUMBER!, carrier: 'global-business-tw' });
    expect(answer).toMatchObject({ carrier: 'global-business-tw', source: 'global-business-tw' });
    expect(answer.attempts[0]).toMatchObject({ source: 'global-business-tw', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(String(event.local_time)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/);
    }
  }, 45_000);

  it('says a number the page has no data for is not found', async () => {
    await expect(direct().track({ number: process.env.GLOBAL_BUSINESS_TW_UNKNOWN_NUMBER ?? '999999999999' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
