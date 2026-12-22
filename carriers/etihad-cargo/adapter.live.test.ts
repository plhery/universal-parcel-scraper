import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const url = process.env.FLARESOLVERR_URL;
const number = process.env.ETIHAD_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number;
const unknown = process.env.ETIHAD_CARGO_UNKNOWN_NUMBER ?? '607-99999992';
const tracker = () => adapter({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: url ? new TrawlClient(url) : null });

describe.skipIf(!url)('Etihad Cargo live retrieval', () => {
  it('reads the milestones of a waybill with their codes', async () => {
    const result = await tracker().track({ number });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.local_time && event.description && event.location && event.provider_code)).toBe(true);
  }, 90_000);

  it('reads a waybill the tracker does not hold as not found', async () => {
    await expect(tracker().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 90_000);
});
