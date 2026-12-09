import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const KNOWN = process.env.TRANS_O_FLEX_TRACKING_NUMBER;
// The delivery address's postcode and house number, kept outside the repository. A
// twenty-four-digit barcode carries its postcode, so the postcode may be left unset then.
const POSTCODE = process.env.TRANS_O_FLEX_POSTCODE;
const HOUSE_NUMBER = process.env.TRANS_O_FLEX_HOUSE_NUMBER;

describe('trans-o-flex live retrieval', () => {
  it.skipIf(!KNOWN || !HOUSE_NUMBER)('retrieves the requested shipment with its address, providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: KNOWN!, carrier: 'trans-o-flex', postcode: POSTCODE ?? null,
      houseNumber: HOUSE_NUMBER! });
    expect(answer).toMatchObject({ carrier: 'trans-o-flex', source: 'trans-o-flex' });
    expect(answer.attempts[0]).toMatchObject({ source: 'trans-o-flex', kind: 'ok' });
    expect(answer.result.current_stage).not.toBeNull();
    expect(answer.result.events.every((event) => event.description && event.time)).toBe(true);
  }, 45_000);

  it.skipIf(!KNOWN)('asks for the house number without a request', async () => {
    await expect(direct().track({ number: KNOWN!, postcode: POSTCODE ?? null })).rejects.toMatchObject({ kind: 'input_required', field: 'houseNumber' });
  });
});
