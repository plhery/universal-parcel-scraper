import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const found = process.env.HELLMANN_PL_TRACKING_NUMBER;

it.skipIf(!found)('reads the events of the order', async () => {
  const result = await tracker.track({ number: found! });
  expect(result.events?.length).toBeGreaterThan(0);
});

it('answers a number without an order inconclusively', async () => {
  await expect(tracker.track({ number: 'TEST0000000000' })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
});
