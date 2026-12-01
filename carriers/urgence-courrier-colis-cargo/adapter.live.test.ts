import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.URGENCE_COURRIER_COLIS_CARGO_TRACKING_NUMBER;
// An invented order id, unless one is given outside the repository.
const unknown = process.env.URGENCE_COURRIER_COLIS_CARGO_UNKNOWN_NUMBER ?? 'DSTEST0113';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Urgence Courrier Colis Cargo live retrieval', () => {
  it.skipIf(!positive)('reads the checkpoints of the requested order at the offsets the tracker states', async () => {
    const result = await direct().track({ number: positive! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /(?:Z|[+-]\d{2}:\d{2})$/.test(String(event.time)) && event.local_time === undefined)).toBe(true);
  }, 60_000);
  it('reads an invented order id as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
