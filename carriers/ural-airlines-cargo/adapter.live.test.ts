import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const { URAL_AIRLINES_CARGO_TRACKING_NUMBER: found, URAL_AIRLINES_CARGO_UNKNOWN_NUMBER: unknown } = process.env;

it.skipIf(!found)('returns the requested air waybill movements', async () => {
  expect((await tracker.track({ number: found! })).events?.length).toBeGreaterThan(0);
});
it.skipIf(!unknown)('reads the 404 for an unknown air waybill', async () => {
  await expect(tracker.track({ number: unknown! })).rejects.toMatchObject({ kind: 'not_found' });
});
