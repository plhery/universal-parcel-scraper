import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.SMART_CARGO_EXPRESS_TRACKING_NUMBER;
// An invented reference, unless one is given outside the repository.
const unknown = process.env.SMART_CARGO_EXPRESS_UNKNOWN_NUMBER ?? 'QZXHG7K2W9';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Smart Cargo Express live retrieval', () => {
  it.skipIf(!positive)('reads dated states of the requested reference', async () => {
    expect((await direct().track({ number: positive! })).events!.length).toBeGreaterThan(0);
  }, 35_000);
  it('reads an invented reference as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 35_000);
});
