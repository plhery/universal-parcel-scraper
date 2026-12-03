import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const number = process.env.FOREX_CARGO_AU_TRACKING_NUMBER ?? numbers.records[0]!.number;
const tracker = () => adapter({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null });

describe('Forex Cargo Australia live tracker', () => {
  it('returns the box’s history on the office’s clock', async () => {
    const result = await tracker().track({ number });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.local_time && event.description)).toBe(true);
  }, 60_000);
  it.skipIf(!process.env.FOREX_CARGO_AU_UNKNOWN_NUMBER)('reads an unknown reference as not found', async () => {
    await expect(tracker().track({ number: process.env.FOREX_CARGO_AU_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
