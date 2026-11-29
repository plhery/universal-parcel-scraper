import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another reference is given.
const NUMBER = process.env.BLUECARE_EXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Bluecare Express live retrieval', () => {
  it('retrieves the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'bluecare-express' });
    expect(answer).toMatchObject({ carrier: 'bluecare-express', source: 'bluecare-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'bluecare-express', kind: 'ok' });
    const { result } = answer;
    // Scans on their wall clock, none in the future.
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.local_time && event.local_time <= new Date(Date.now() + 86_400_000).toISOString())).toBe(true);
  }, 30_000);

  it('reads an invented reference as not found', async () => {
    await expect(direct().track({ number: process.env.BLUECARE_EXPRESS_UNKNOWN_NUMBER ?? 'BCEZZ9988776655YQ' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
