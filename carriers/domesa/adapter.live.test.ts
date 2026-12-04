import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Domesa live retrieval', () => {
  it.skipIf(!process.env.DOMESA_TRACKING_NUMBER)('retrieves the history of the requested guía with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.DOMESA_TRACKING_NUMBER!, carrier: 'domesa' });
    expect(answer).toMatchObject({ carrier: 'domesa', source: 'domesa' });
    expect(answer.attempts[0]).toMatchObject({ source: 'domesa', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  // Domesa numbers its guías densely, so an invented guía of the current length can be someone's: this one is longer.
  it('reads an unknown guía as not found', async () => {
    await expect(direct().track({ number: process.env.DOMESA_UNKNOWN_NUMBER ?? '999999999999' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
