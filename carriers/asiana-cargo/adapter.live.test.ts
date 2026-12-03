import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// The example waybill explainer pages give, which Asiana lists without a booking or an event.
const LISTED = '988-12345675';
const tracker = () => adapter({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null });

describe('Asiana Cargo live trace', () => {
  it.skipIf(!process.env.ASIANA_CARGO_TRACKING_NUMBER)('returns the waybill’s events on UTC clocks', async () => {
    const result = await tracker().track({ number: process.env.ASIANA_CARGO_TRACKING_NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.time?.endsWith('Z') && event.description && event.location)).toBe(true);
  }, 60_000);
  it('reads the listed example as known without history', async () => {
    await expect(tracker().track({ number: LISTED })).rejects.toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
  }, 60_000);
  it.skipIf(!process.env.ASIANA_CARGO_UNKNOWN_NUMBER)('reads an unknown waybill as not found', async () => {
    await expect(tracker().track({ number: process.env.ASIANA_CARGO_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
