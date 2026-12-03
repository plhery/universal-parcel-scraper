import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another air waybill is given.
const NUMBER = process.env.DELIVERDIRECT_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('DeliverDirect live retrieval', () => {
  it('retrieves the history of the requested air waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'deliverdirect' });
    expect(answer).toMatchObject({ carrier: 'deliverdirect', source: 'deliverdirect' });
    expect(answer.attempts[0]).toMatchObject({ source: 'deliverdirect', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unused air waybill as not found', async () => {
    await expect(direct().track({ number: process.env.DELIVERDIRECT_UNKNOWN_NUMBER ?? 'ZZZ00000000' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
