import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it('reads the milestones of a waybill', async () => {
  const result = await tracker.track({ number: process.env.PHILIPPINE_AIRLINES_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number });
  expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ provider_code: 'BKD', local_time: expect.any(String), location: expect.any(String) })]));
}, 30_000);

it('reads an unknown waybill as one the tracker has no record of', async () => {
  await expect(tracker.track({ number: process.env.PHILIPPINE_AIRLINES_CARGO_UNKNOWN_NUMBER ?? '079-99999992' })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
}, 30_000);
