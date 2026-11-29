import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('PalletOnline live retrieval', () => {
  it.skipIf(!process.env.PALLETONLINE_TRACKING_NUMBER)('retrieves dated scans for the requested order ID with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PALLETONLINE_TRACKING_NUMBER!, carrier: 'palletonline' });
    expect(answer).toMatchObject({ carrier: 'palletonline', source: 'palletonline', attempts: [{ source: 'palletonline', kind: 'ok' }] });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan keeps its wall clock, which the carrier's one zone dates.
    expect(answer.result.events.every(event => event.local_time && event.description && event.time_zone === 'Europe/London')).toBe(true);
    expect(answer.result.events.some(event => event.stage)).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.PALLETONLINE_UNKNOWN_NUMBER)('reads the tracker’s answer for an unknown order ID as not found', async () => {
    await expect(direct().track({ number: process.env.PALLETONLINE_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
