import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public samples DoorDash's documentation shows have expired, so a current parcel comes from the environment.
const number = process.env.DOORDASH_TRACKING_NUMBER;

it.skipIf(!number)('reads the status of a DashLink parcel', async () => {
  const result = await tracker.track({ number: number! });
  expect(result).toMatchObject({ provider_code: expect.stringMatching(/^[a-z_]+$/), last_status_text: expect.any(String) });
}, 30_000);

it('reads an unknown number as not found', async () => {
  await expect(tracker.track({ number: 'DDZZZZ99999999999' })).rejects.toMatchObject({ kind: 'not_found' });
}, 30_000);
