import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another waybill is given.
const NUMBER = process.env.PONY_EXPRESS_TRACKING_NUMBER ?? numbers.records[1]!.number;

describe('Pony Express live retrieval', () => {
  it('retrieves the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'pony-express' });
    expect(answer).toMatchObject({ carrier: 'pony-express', source: 'pony-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'pony-express', kind: 'ok' });
    // Scans on their terminal's wall clock, none in the future.
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.local_time && event.local_time <= new Date().toISOString())).toBe(true);
  });

  it.skipIf(!process.env.PONY_EXPRESS_UNKNOWN_NUMBER)('reads an unknown waybill as not found', async () => {
    await expect(direct().track({ number: process.env.PONY_EXPRESS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
