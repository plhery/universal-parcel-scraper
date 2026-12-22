import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const { SALAM_PACIFIC_INDONESIA_LINES_TRACKING_NUMBER: found, SALAM_PACIFIC_INDONESIA_LINES_UNKNOWN_NUMBER: unknown } = process.env;

// A container whose ship has not left yet has its voyage's estimates only.
it.skipIf(!found)('returns the requested container’s voyage', async () => {
  const answer = await tracker.track({ number: found! }).catch((error: unknown) => error);
  if (answer instanceof Error) expect(answer).toMatchObject({ reason: 'listed', plannedEvents: expect.arrayContaining([expect.anything()]) });
  else expect(answer).toMatchObject({ events: expect.arrayContaining([expect.anything()]) });
});
it.skipIf(!unknown)('reads the carrier’s empty search', async () => {
  await expect(tracker.track({ number: unknown! })).rejects.toMatchObject({ kind: 'not_found' });
});
