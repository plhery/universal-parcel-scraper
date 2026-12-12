import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Daiichi Freight System live retrieval', () => {
  it.skipIf(!process.env.DAIICHI_TRACKING_NUMBER)('retrieves the history of the requested consignment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DAIICHI_TRACKING_NUMBER!, carrier: 'daiichi' });
    expect(answer).toMatchObject({ carrier: 'daiichi', source: 'daiichi' });
    expect(answer.attempts[0]).toMatchObject({ source: 'daiichi', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every milestone is a minute in Japan's zone.
    expect(answer.result.events.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/.test(String(event.time)))).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.DAIICHI_UNKNOWN_NUMBER ?? '12345678903';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
