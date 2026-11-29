import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The delivered public sample, unless another number is given.
const GIVEN = process.env.TOTAL_TRANSPORTATION_TRACKING_NUMBER;
const NUMBER = GIVEN ?? numbers.records.find((record) => record.context.assessment === 'confirmed')!.number;

describe('Total Transportation live retrieval', () => {
  it('retrieves the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'total-transportation' });
    expect(answer).toMatchObject({ carrier: 'total-transportation', source: 'total-transportation' });
    expect(answer.attempts[0]).toMatchObject({ source: 'total-transportation', kind: 'ok' });
    const { result } = answer;
    expect(result.last_status_text).toEqual(expect.any(String));
    // Every row keeps its wall clock.
    for (const event of result.events) expect(event.local_time).toEqual(expect.any(String));
    if (!GIVEN) {
      expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
      expect(result.events.find((event) => event.description === 'Delivered')?.location).toMatch(/^\p{L}[\p{L} .'-]+, [A-Z]{2}$/u);
    }
  }, 45_000);

  it('reads the trace’s answer for an invented PRO as not found', async () => {
    await expect(direct().track({ number: '9999999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
