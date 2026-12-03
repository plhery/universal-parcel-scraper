import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public number can be kept, so the history check runs only with one given outside the repository.
const NUMBER = process.env.PARCELGRID_TRACKING_NUMBER;
// An invented number of the shape the tracker takes.
const UNKNOWN = process.env.PARCELGRID_UNKNOWN_NUMBER ?? 'DEMO#40217';

describe('ParcelGrid live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the journey of the requested parcel', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && !Number.isNaN(Date.parse(String(event.time))))).toBe(true);
    expect(result.current_stage).toBeTruthy();
  }, 45_000);

  it('reads a number the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
