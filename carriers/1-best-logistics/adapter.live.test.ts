import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

// ONE_BEST_LOGISTICS_TRACKING_NUMBER=<load or PRO number> ONE_BEST_LOGISTICS_UNKNOWN_NUMBER=<number> npm run test:carriers:live -- carriers/1-best-logistics
const NUMBER = process.env.ONE_BEST_LOGISTICS_TRACKING_NUMBER?.trim() ?? '';
// An invented number of both kinds the tenant is asked about.
const UNKNOWN = process.env.ONE_BEST_LOGISTICS_UNKNOWN_NUMBER?.trim() || '9999999901';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('1 Best Logistics live retrieval', () => {
  it.skipIf(!NUMBER)('reads the requested load’s status with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: '1-best-logistics' });
    expect(answer).toMatchObject({ carrier: '1-best-logistics', source: '1-best-logistics' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
