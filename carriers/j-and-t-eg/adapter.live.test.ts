import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const KNOWN = process.env.J_AND_T_EG_TRACKING_NUMBER;
// The last four digits of the parcel's recipient's or sender's phone, kept outside the repository.
const DIGITS = process.env.J_AND_T_EG_PHONE_DIGITS;

describe('J&T Express Egypt live retrieval', () => {
  it.skipIf(!KNOWN || !DIGITS)('retrieves the history of the requested waybill with its phone digits, providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: KNOWN!, carrier: 'j-and-t-eg', phoneDigits: DIGITS! });
    expect(answer).toMatchObject({ carrier: 'j-and-t-eg', source: 'j-and-t-eg' });
    expect(answer.attempts[0]).toMatchObject({ source: 'j-and-t-eg', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && !event.local_time
      && (!event.time || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+0[23]:00$/.test(String(event.time))))).toBe(true);
  }, 45_000);

  it('reads a waybill that was never issued as not found', async () => {
    await expect(direct().track({ number: 'JEG000000000000', phoneDigits: '0000' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
