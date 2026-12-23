import { describe, expect, it } from 'vitest';
import { createTracker } from '../../facade/index.js';

const KNOWN = process.env.J_AND_T_CO_TRACKING_NUMBER;
// The last four digits of the parcel's recipient's or sender's phone, kept outside the repository.
const DIGITS = process.env.J_AND_T_CO_PHONE_DIGITS;

describe('J&T Express Colombia live retrieval', () => {
  it.skipIf(!KNOWN || !DIGITS)('retrieves the history of the requested waybill with its phone digits, providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: KNOWN!, carrier: 'j-and-t-co', phoneDigits: DIGITS! });
    expect(answer).toMatchObject({ carrier: 'j-and-t-co', source: 'j-and-t-co' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && /Z$/.test(String(event.time)))).toBe(true);
  }, 45_000);
});
