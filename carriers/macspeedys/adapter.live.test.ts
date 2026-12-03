import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public number is known, so the status check runs only with one given outside the repository.
const NUMBER = process.env.MACSPEEDYS_TRACKING_NUMBER;
const UNKNOWN = process.env.MACSPEEDYS_UNKNOWN_NUMBER;

describe("MacSpeedy's live retrieval", () => {
  it.skipIf(!NUMBER)('reads the requested parcel’s status', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.last_status_text).toBeTruthy();
  }, 45_000);

  it.skipIf(!UNKNOWN)('reads a number the site holds no parcel for as not found', async () => {
    await expect(direct().track({ number: UNKNOWN! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
