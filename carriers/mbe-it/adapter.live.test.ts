import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.MBE_IT_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('MBE Italy live retrieval', () => {
  it('retrieves the shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'mbe-it' });
    expect(answer).toMatchObject({ carrier: 'mbe-it', source: 'mbe-it' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mbe-it', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown code as not found', async () => {
    const unknown = process.env.MBE_IT_UNKNOWN_NUMBER ?? 'IT0000-0V-0000000000';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
