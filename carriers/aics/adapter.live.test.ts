import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// No public number is known: a shipment's number comes from outside the repository.
const positive = process.env.AICS_TRACKING_NUMBER;
const unknown = process.env.AICS_UNKNOWN_NUMBER ?? 'AI99999917';
const carrier = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('AICS live guest retrieval', () => {
  it.skipIf(!positive)('reads a shipment bound to the whole number', async () => {
    const result = await carrier().track({ number: positive! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.local_time && event.description && !event.time)).toBe(true);
  }, 20_000);
  it('reports an invented number as not found', async () => {
    await expect(carrier().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 20_000);
  it('reports an invented number of the franchise service as not found', async () => {
    await expect(carrier().track({ number: process.env.AICS_FRANCHISE_UNKNOWN_NUMBER ?? '3099999917' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 20_000);
});
