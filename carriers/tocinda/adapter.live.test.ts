import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public number is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.TOCINDA_TRACKING_NUMBER;

describe('Tocinda live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the history of the requested parcel', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
  }, 45_000);

  it('reads a number the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.TOCINDA_UNKNOWN_NUMBER ?? 'ZXZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
