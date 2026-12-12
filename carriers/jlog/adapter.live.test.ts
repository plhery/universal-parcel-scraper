import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// The adapter is asked directly: the facade takes a reference of letters alone only when a detection rule claims it.
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('JLog live retrieval', () => {
  it.skipIf(!process.env.JLOG_TRACKING_NUMBER)('retrieves the history of the requested shipment', async () => {
    const result = await direct().track({ number: process.env.JLOG_TRACKING_NUMBER! });
    expect(result.events?.length).toBeGreaterThan(0);
    // Every event has its wording and an instant with the offset the page states.
    expect(result.events?.every((event) => event.description && /[+-]\d{2}:\d{2}$/.test(String(event.time)))).toBe(true);
    expect(result.status).not.toBe('unknown');
  }, 45_000);

  it('reads an unknown reference as not found', async () => {
    await expect(direct().track({ number: process.env.JLOG_UNKNOWN_NUMBER ?? 'ZZQXWQZKB' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
