import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// No public DDU Express number is known: a shipment's number comes from outside the repository.
const positive = process.env.DDU_EXPRESS_TRACKING_NUMBER;
const carrier = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DDU Express live retrieval', () => {
  it.skipIf(!positive)('reads a shipment bound to the whole number on wall clocks', async () => {
    const result = await carrier().track({ number: positive! });
    expect(result.last_status_text).toEqual(expect.any(String));
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.local_time && event.description && !event.time)).toBe(true);
  }, 60_000);

  it('reads an invented number as not found', async () => {
    await expect(carrier().track({ number: process.env.DDU_EXPRESS_UNKNOWN_NUMBER ?? '99999917' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
