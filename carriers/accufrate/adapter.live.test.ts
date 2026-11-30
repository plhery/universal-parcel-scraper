import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another BOL or PRO is given.
const NUMBER = process.env.ACCUFRATE_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('accuFRATE live retrieval', () => {
  it('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'accufrate' });
    expect(answer).toMatchObject({ carrier: 'accufrate', source: 'accufrate' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 30_000);

  it('reads an unused number as not found', async () => {
    await expect(direct().track({ number: process.env.ACCUFRATE_UNKNOWN_NUMBER ?? 'ZZ0000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
