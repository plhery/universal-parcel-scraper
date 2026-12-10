import { expect, it } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const number = process.env.TURKISH_CARGO_TRACKING_NUMBER;
const unknown = process.env.TURKISH_CARGO_UNKNOWN_NUMBER;

it.skipIf(!number)('reads the station messages of a published Turkish Cargo waybill', async () => {
  const result = await tracker.track({ number: number! });
  expect(result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ provider_code: expect.stringMatching(/^[A-Z]{3}$/), local_time: expect.any(String), location: expect.stringMatching(/^[A-Z]{3}$/) }),
  ]));
}, 20_000);

it.skipIf(!unknown)('answers an unknown Turkish Cargo waybill as not found', async () => {
  await expect(tracker.track({ number: unknown! })).rejects.toBeInstanceOf(NotFoundError);
}, 20_000);
