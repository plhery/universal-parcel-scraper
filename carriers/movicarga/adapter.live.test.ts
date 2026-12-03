import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Movicarga live retrieval', () => {
  it.skipIf(!process.env.MOVICARGA_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.MOVICARGA_TRACKING_NUMBER!, carrier: 'movicarga' });
    expect(answer).toMatchObject({ carrier: 'movicarga', source: 'movicarga' });
    expect(answer.attempts[0]).toMatchObject({ source: 'movicarga', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    // Statuses with their wording and an instant, none in the future.
    expect(result.events.every((event) => event.description && event.time && Date.parse(event.time) <= Date.now())).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.MOVICARGA_UNKNOWN_NUMBER ?? 'ZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
