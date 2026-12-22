import { expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const known = process.env.AVIANCA_CARGO_TRACKING_NUMBER;

it.skipIf(!known)('reads the milestones of a waybill', async () => {
  const result = await tracker.track({ number: known! });
  expect(result.events).toEqual(expect.arrayContaining([expect.objectContaining({ time: expect.any(String), provider_code: expect.any(String) })]));
}, 30_000);

it('reads an unknown waybill as inconclusive', async () => {
  await expect(tracker.track({ number: process.env.AVIANCA_CARGO_UNKNOWN_NUMBER ?? '729-99999992' })).rejects.toMatchObject({ kind: 'indeterminate' });
}, 30_000);
