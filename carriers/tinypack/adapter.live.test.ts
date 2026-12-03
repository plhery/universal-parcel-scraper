import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TinyPack live retrieval', () => {
  it.skipIf(!process.env.TINYPACK_TRACKING_NUMBER)('retrieves the history of the requested guía with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TINYPACK_TRACKING_NUMBER!, carrier: 'tinypack' });
    expect(answer).toMatchObject({ carrier: 'tinypack', source: 'tinypack' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tinypack', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown guía as not found', async () => {
    await expect(direct().track({ number: process.env.TINYPACK_UNKNOWN_NUMBER ?? 'ZZQ987654321' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
