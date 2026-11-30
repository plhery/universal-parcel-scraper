import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.UNIEURO_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Unieuro live retrieval', () => {
  it('retrieves the order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'unieuro' });
    expect(answer).toMatchObject({ carrier: 'unieuro', source: 'unieuro' });
    expect(answer.attempts[0]).toMatchObject({ source: 'unieuro', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && /T\d{2}:\d{2}:00$/.test(event.local_time ?? ''))).toBe(true);
  }, 30_000);

  it('reads an unknown order as not found', async () => {
    const unknown = process.env.UNIEURO_UNKNOWN_NUMBER ?? '99999990';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
