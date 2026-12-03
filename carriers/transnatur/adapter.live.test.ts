import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TransNatur live retrieval', () => {
  it.skipIf(!process.env.TRANSNATUR_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TRANSNATUR_TRACKING_NUMBER!, carrier: 'transnatur' });
    expect(answer).toMatchObject({ carrier: 'transnatur', source: 'transnatur' });
    expect(answer.attempts[0]).toMatchObject({ source: 'transnatur', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every step keeps the tracker's wall clock to the minute, which the result reads on its place's zone.
    expect(answer.result.events.every((event) => event.description
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(String(event.local_time)))).toBe(true);
    expect(answer.result.events.some((event) => event.stage)).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.TRANSNATUR_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.TRANSNATUR_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
