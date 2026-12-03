import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.ENVIOS_PARA_NICARAGUA_TRACKING_NUMBER;
// An invented guide, unless one is given outside the repository.
const unknown = process.env.ENVIOS_PARA_NICARAGUA_UNKNOWN_NUMBER ?? 'QZXTPK9W7V4';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Envíos para Nicaragua live retrieval', () => {
  it.skipIf(!positive)('reads dated movements of the requested guide', async () => {
    expect((await direct().track({ number: positive! })).events!.length).toBeGreaterThan(0);
  }, 35_000);
  it('reads an invented guide as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 35_000);
});
