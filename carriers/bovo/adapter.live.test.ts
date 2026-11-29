import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import corpus from './numbers.json' with { type: 'json' };

const direct = () => adapter({ fetcher: fetch, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

// The first confirmed public sample, unless a number is given outside the repository.
const sample = (corpus.records as { number: string; quarantine?: boolean; context?: { assessment?: string } }[])
  .find((record) => record.context?.assessment === 'confirmed' && !record.quarantine);
const number = process.env.BOVO_TRACKING_NUMBER ?? sample?.number;
// Bovo's numbers run densely, so a made-up one can be a stranger's parcel: the
// not-found check runs only with a number given outside the repository.
const unknown = process.env.BOVO_UNKNOWN_NUMBER;

describe('Bovo live retrieval', () => {
  it('retrieves the movements of the requested shipment', async () => {
    expect(number).toBeDefined();
    const result = await direct().track({ number: number! });
    expect(result.events?.length).toBeGreaterThan(0);
    // Every movement has a title and a wall clock without an offset.
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(event.local_time ?? ''))).toBe(true);
    expect(result).not.toHaveProperty('receiver_name');
  }, 45_000);

  it.skipIf(!unknown)('reads a number Bovo does not know as not found', async () => {
    await expect(direct().track({ number: unknown! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
