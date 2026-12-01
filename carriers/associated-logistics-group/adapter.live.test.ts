import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

// ASSOCIATED_LOGISTICS_GROUP_TRACKING_NUMBER=<load or PRO number> ASSOCIATED_LOGISTICS_GROUP_UNKNOWN_NUMBER=<number> npm run test:carriers:live -- carriers/associated-logistics-group
const NUMBER = process.env.ASSOCIATED_LOGISTICS_GROUP_TRACKING_NUMBER?.trim() ?? '';
// An invented number of both kinds the tenant is asked about.
const UNKNOWN = process.env.ASSOCIATED_LOGISTICS_GROUP_UNKNOWN_NUMBER?.trim() || '9999999901';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Associated Logistics Group live retrieval', () => {
  it.skipIf(!NUMBER)('reads the requested load’s status with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'associated-logistics-group' });
    expect(answer).toMatchObject({ carrier: 'associated-logistics-group', source: 'associated-logistics-group' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
