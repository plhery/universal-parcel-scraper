import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const number = process.env.SAUDIA_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Saudia Cargo live retrieval', () => {
  it('reads the airports of a waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: number, carrier: 'saudia-cargo' });
    expect(answer).toMatchObject({ carrier: 'saudia-cargo', source: 'saudia-cargo' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.location)).toBe(true);
  }, 45_000);

  it('answers a waybill it does not hold as not found', async () => {
    await expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number: '065-99999992' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
