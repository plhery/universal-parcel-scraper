import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const tracker = () => adapter({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null });

describe('AirZeta live trace', () => {
  it.skipIf(!process.env.AIRZETA_TRACKING_NUMBER)('returns the waybill’s events on UTC clocks', async () => {
    const result = await tracker().track({ number: process.env.AIRZETA_TRACKING_NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.time?.endsWith('Z') && event.description && event.location)).toBe(true);
  }, 60_000);
  it.skipIf(!process.env.AIRZETA_UNKNOWN_NUMBER)('reads an unknown waybill as not found', async () => {
    await expect(tracker().track({ number: process.env.AIRZETA_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
