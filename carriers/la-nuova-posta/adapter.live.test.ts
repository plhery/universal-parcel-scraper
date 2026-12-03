import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('La Nuova Posta live retrieval', () => {
  it.skipIf(!process.env.LA_NUOVA_POSTA_TRACKING_NUMBER)('retrieves the history of the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.LA_NUOVA_POSTA_TRACKING_NUMBER!, carrier: 'la-nuova-posta' });
    expect(answer).toMatchObject({ carrier: 'la-nuova-posta', source: 'la-nuova-posta' });
    expect(answer.attempts[0]).toMatchObject({ source: 'la-nuova-posta', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.LA_NUOVA_POSTA_UNKNOWN_NUMBER ?? '1000010000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
