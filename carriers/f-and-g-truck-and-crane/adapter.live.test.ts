import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.F_AND_G_TRUCK_AND_CRANE_TRACKING_NUMBER;
// An invented order id, unless one is given outside the repository.
const unknown = process.env.F_AND_G_TRUCK_AND_CRANE_UNKNOWN_NUMBER ?? 'DSTEST0124';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('F&G Truck & Crane live retrieval', () => {
  it.skipIf(!positive)('reads the checkpoints of the requested order at the offsets the tracker states', async () => {
    const result = await direct().track({ number: positive! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /(?:Z|[+-]\d{2}:\d{2})$/.test(String(event.time)) && event.local_time === undefined)).toBe(true);
  }, 60_000);
  it('reads an invented order id as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
