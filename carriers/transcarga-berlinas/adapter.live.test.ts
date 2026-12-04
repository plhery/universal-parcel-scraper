import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.TRANSCARGA_BERLINAS_TRACKING_NUMBER;
// An invented guide, unless one is given outside the repository.
const unknown = process.env.TRANSCARGA_BERLINAS_UNKNOWN_NUMBER ?? 'ZZZZZZZZ000000000000000';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Transcarga Berlinas live retrieval', () => {
  it.skipIf(!positive)('reads the timeline of the requested guide as Bogotá wall clocks', async () => {
    const result = await direct().track({ number: positive! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(event.local_time ?? ''))).toBe(true);
  }, 60_000);
  it('reads an invented guide as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
