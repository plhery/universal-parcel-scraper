import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SBS Sokuhai live retrieval', () => {
  it.skipIf(!process.env.SBS_SOKUHAI_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SBS_SOKUHAI_TRACKING_NUMBER!, carrier: 'sbs-sokuhai' });
    expect(answer).toMatchObject({ carrier: 'sbs-sokuhai', source: 'sbs-sokuhai' });
    expect(answer.attempts[0]).toMatchObject({ source: 'sbs-sokuhai', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every step has its label and an instant on Tokyo's clock.
    expect(answer.result.events.every((event) => event.description && /\+09:00$/.test(String(event.time)))).toBe(true);
    expect(answer.result.status).not.toBe('unknown');
  }, 45_000);

  it('reads a number it holds no history for as not found', async () => {
    await expect(direct().track({ number: process.env.SBS_SOKUHAI_UNKNOWN_NUMBER ?? '0000000000019' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
