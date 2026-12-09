import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter } from './adapter.js';

const number = process.env.POS_INDONESIA_TRACKING_NUMBER ?? 'LP107221675JP';
const url = process.env.FLARESOLVERR_URL;
const tracker = () => adapter({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: url ? new TrawlClient(url) : null });

describe('Pos Indonesia live tracker', () => {
  it.skipIf(!url)('returns the item’s scans on their offices’ wall clocks', async () => {
    const result = await tracker().track({ number });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => !event.time && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time))
      && event.description)).toBe(true);
  }, 90_000);
  it.skipIf(!url)('reads an unknown number as not found', async () => {
    await expect(tracker().track({ number: 'P2607019990002' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 90_000);
});
