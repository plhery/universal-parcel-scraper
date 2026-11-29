import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another package number is given.
const NUMBER = process.env.POSTA_BEZ_HRANIC_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Pošta bez hranic live retrieval', () => {
  it('retrieves the requested package with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'posta-bez-hranic' });
    expect(answer).toMatchObject({ carrier: 'posta-bez-hranic', source: 'posta-bez-hranic' });
    expect(answer.attempts[0]).toMatchObject({ source: 'posta-bez-hranic', kind: 'ok' });
    const { result } = answer;
    expect(result.delivery_tracking_number).toMatch(/^[A-Z0-9]{4,40}$/);
    // Scans on their wall clock, none in the future.
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.local_time && event.local_time <= new Date().toISOString())).toBe(true);
  }, 30_000);

  it('reads an invented package number as not found', async () => {
    await expect(direct().track({ number: process.env.POSTA_BEZ_HRANIC_UNKNOWN_NUMBER ?? '4728-ZZ99887766' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
