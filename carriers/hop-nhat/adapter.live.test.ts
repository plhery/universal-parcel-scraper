import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another number is given.
const NUMBER = process.env.HOP_NHAT_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Hợp Nhất Express live retrieval', () => {
  it('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'hop-nhat' });
    expect(answer).toMatchObject({ carrier: 'hop-nhat', source: 'hop-nhat' });
    expect(answer.attempts[0]).toMatchObject({ source: 'hop-nhat', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    // Every update is an instant at the offset the page states.
    for (const event of result.events) expect(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/.test(String(event.time))).toBe(true);
    if (!process.env.HOP_NHAT_TRACKING_NUMBER) expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2019-11-04T15:49:00+07:00' });
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    // The tracking form's placeholder.
    await expect(direct().track({ number: process.env.HOP_NHAT_UNKNOWN_NUMBER ?? '893020080682251' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
