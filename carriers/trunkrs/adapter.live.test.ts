import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const number = process.env.TRUNKRS_TRACKING_NUMBER;
const postcode = process.env.TRUNKRS_POSTCODE;

describe('Trunkrs live retrieval', () => {
  it.skipIf(!number || !postcode)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: number!, carrier: 'trunkrs', postcode });
    expect(answer).toMatchObject({ carrier: 'trunkrs', source: 'trunkrs' });
    expect(answer.attempts[0]).toMatchObject({ source: 'trunkrs', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.time && event.provider_code)).toBe(true);
  }, 30_000);

  it.skipIf(!process.env.TRUNKRS_UNKNOWN_NUMBER || !postcode)('reads an unknown number as inconclusive, as a wrong postcode is', async () => {
    await expect(adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null })
      .track({ number: process.env.TRUNKRS_UNKNOWN_NUMBER!, postcode })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 30_000);
});
