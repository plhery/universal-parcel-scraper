import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public number is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.ABUJA_ERRANDS_TRACKING_NUMBER;
const UNKNOWN = process.env.ABUJA_ERRANDS_UNKNOWN_NUMBER;

describe('AbujaErrands live retrieval', () => {
  it.skipIf(!NUMBER)('reads the requested shipment and its status', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.provider_code).toBeTruthy();
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!UNKNOWN)('reads a number the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
