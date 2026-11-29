import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';
import numbers from './numbers.json' with { type: 'json' };

// The delivered public samples, unless another number is given.
const GIVEN = process.env.PUROLATOR_FREIGHT_TRACKING_NUMBER;
const NUMBERS = GIVEN ? [GIVEN] : numbers.records.slice(0, 2).map((record) => record.number);

describe('Purolator Freight live retrieval', () => {
  it.each(NUMBERS)('retrieves the requested shipment with providers disabled', async (number) => {
    const answer = await createTracker({ providers: [] }).track({ number, carrier: 'purolator-freight' });
    expect(answer).toMatchObject({ carrier: 'purolator-freight', source: 'purolator-freight' });
    expect(answer.attempts[0]).toMatchObject({ source: 'purolator-freight', kind: 'ok' });
    const { result } = answer;
    expect(result.last_status_text).toEqual(expect.any(String));
    // Every row keeps its wall clock.
    for (const event of result.events) expect(event.local_time).toEqual(expect.any(String));
    if (!GIVEN) {
      expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
      expect(result.events.find((event) => event.description === 'Delivered')?.location).toMatch(/^\p{L}[\p{L} .'-]+, [A-Z]{2}$/u);
    }
  }, 45_000);
});
