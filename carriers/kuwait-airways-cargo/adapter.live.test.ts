import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const number = process.env.KUWAIT_AIRWAYS_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Kuwait Airways Cargo live retrieval', () => {
  it('reads the stations of a waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: number!, carrier: 'kuwait-airways-cargo' });
    expect(answer).toMatchObject({ carrier: 'kuwait-airways-cargo', source: 'kuwait-airways-cargo' });
    expect(answer.result.events!.length).toBeGreaterThan(0);
    expect(answer.result.events!.every((event) => event.description && event.location && event.provider_code)).toBe(true);
  }, 45_000);

  it('answers a waybill it does not hold as not found', async () => {
    await expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }).track({ number: '229-99999992' }))
      .rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
