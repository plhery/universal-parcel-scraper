import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public number is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.KARIBU_PARCELS_TRACKING_NUMBER;
// An invented number of letters and digits.
const UNKNOWN = process.env.KARIBU_PARCELS_UNKNOWN_NUMBER ?? 'KP58273916';

describe('Karibu Parcels live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the history of the requested parcel', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time ?? event.local_time))).toBe(true);
  }, 45_000);

  it('reads a number the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
