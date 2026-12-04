import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.ENVIOS_SIN_FRONTERAS_TRACKING_NUMBER;
// An invented reference, unless one is given outside the repository.
const unknown = process.env.ENVIOS_SIN_FRONTERAS_UNKNOWN_NUMBER ?? 'QZXHG7K2W9';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Envíos Sin Fronteras live retrieval', () => {
  it.skipIf(!positive)('reads dated states of the requested reference', async () => {
    expect((await direct().track({ number: positive! })).events!.length).toBeGreaterThan(0);
  }, 35_000);
  it('reads an invented reference as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 35_000);
});
