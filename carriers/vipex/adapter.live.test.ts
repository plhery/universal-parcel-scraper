import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public code is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.VIPEX_TRACKING_NUMBER;
// An invented code of the shape the tracker takes.
const UNKNOWN = process.env.VIPEX_UNKNOWN_NUMBER ?? 'VX58273916';

describe('VIPex live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the history of the requested parcel', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && !Number.isNaN(Date.parse(String(event.time))))).toBe(true);
  }, 45_000);

  it('reads a code the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
