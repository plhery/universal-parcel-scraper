import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public code is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.TUMABODA_TRACKING_NUMBER;
// An invented code in the shape of the form's example.
const UNKNOWN = process.env.TUMABODA_UNKNOWN_NUMBER ?? 'TB-58273916';

describe('TumaBoda live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the history of the requested delivery', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time ?? event.local_time))).toBe(true);
  }, 45_000);

  it('reads a code the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
