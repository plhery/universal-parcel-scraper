import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.SZXPWL_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Xingpeng Logistics live retrieval', () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'szxpwl' });
    expect(answer).toMatchObject({ carrier: 'szxpwl', source: 'szxpwl' });
    expect(answer.attempts[0]).toMatchObject({ source: 'szxpwl', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    // Letters and digits mixed, unlike the firm's bare digits.
    const unknown = process.env.SZXPWL_UNKNOWN_NUMBER ?? 'ZZQ7319X';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
