import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it('reads the milestones of a waybill', async () => {
  const result = await tracker.track({ number: process.env.UNITED_AIRLINES_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number });
  expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ time: expect.any(String), stage: expect.any(String) })]));
}, 30_000);

it('reads an unknown waybill as not found', async () => {
  await expect(tracker.track({ number: process.env.UNITED_AIRLINES_CARGO_UNKNOWN_NUMBER ?? '016-12345675' })).rejects.toMatchObject({ kind: 'not_found' });
}, 30_000);
