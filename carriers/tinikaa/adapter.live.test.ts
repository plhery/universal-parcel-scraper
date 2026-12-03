import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public reference is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.TINIKAA_TRACKING_NUMBER;
const UNKNOWN = process.env.TINIKAA_UNKNOWN_NUMBER;

describe('Tinikaa live retrieval', () => {
  it.skipIf(!NUMBER)('reads the requested delivery and its steps', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.provider_code).toBeTruthy();
    expect(result.events!.every((event) => event.description && event.time)).toBe(true);
  }, 45_000);

  it.skipIf(!UNKNOWN)('reads a reference the site does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
