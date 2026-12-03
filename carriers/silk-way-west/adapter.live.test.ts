import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const { SILK_WAY_WEST_TRACKING_NUMBER: found, SILK_WAY_WEST_UNKNOWN_NUMBER: unknown } = process.env;

it.skipIf(!found)('returns the requested air waybill status updates', async () => {
  expect((await tracker.track({ number: found! })).events?.length).toBeGreaterThan(0);
});
it.skipIf(!unknown)('reads ENXT’s 404 for an unknown air waybill', async () => {
  await expect(tracker.track({ number: unknown! })).rejects.toMatchObject({ kind: 'not_found' });
});
