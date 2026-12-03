import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.NEW_CREATION_INTERNATIONAL_TRACKING_NUMBER;
// An invented number unless another is given.
const unknown = process.env.NEW_CREATION_INTERNATIONAL_UNKNOWN_NUMBER ?? 'NC0000000417';
const carrier = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('new-creation-international live guest retrieval', () => {
  it.skipIf(!positive)('reads a shipment bound to the whole number', async () => {
    const result = await carrier().track({ number: positive! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.local_time && event.description)).toBe(true);
  }, 20_000);
  it('reports an unknown number as not found', async () => {
    await expect(carrier().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 20_000);
});
