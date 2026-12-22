import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const url = process.env.FLARESOLVERR_URL;
const number = process.env.AIR_FRANCE_KLM_CARGO_TRACKING_NUMBER ?? numbers.records[0]!.number;
const unknown = process.env.AIR_FRANCE_KLM_CARGO_UNKNOWN_NUMBER ?? '074-99999992';
const tracker = () => adapter({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: url ? new TrawlClient(url) : null });

describe.skipIf(!url)('Air France KLM Martinair Cargo live retrieval', () => {
  it('reads the milestones of a waybill with their offsets', async () => {
    const result = await tracker().track({ number });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => /[+-]\d{2}:\d{2}$/.test(event.time ?? '') && event.description && event.location)).toBe(true);
  }, 90_000);

  it('reads a waybill the tracker does not hold as not found', async () => {
    await expect(tracker().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 90_000);
});
