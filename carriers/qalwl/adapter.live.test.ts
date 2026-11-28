import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.QALWL_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe("Qi'anli Logistics live retrieval", () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'qalwl' });
    expect(answer).toMatchObject({ carrier: 'qalwl', source: 'qalwl' });
    expect(answer.attempts[0]).toMatchObject({ source: 'qalwl', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown waybill as inconclusive', async () => {
    const unknown = process.env.QALWL_UNKNOWN_NUMBER ?? 'QAL260999000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 45_000);
});
