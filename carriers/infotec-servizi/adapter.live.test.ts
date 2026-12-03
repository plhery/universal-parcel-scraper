import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Infotec Servizi live retrieval', () => {
  it.skipIf(!process.env.INFOTEC_SERVIZI_TRACKING_NUMBER)('retrieves the history of the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.INFOTEC_SERVIZI_TRACKING_NUMBER!, carrier: 'infotec-servizi' });
    expect(answer).toMatchObject({ carrier: 'infotec-servizi', source: 'infotec-servizi' });
    expect(answer.attempts[0]).toMatchObject({ source: 'infotec-servizi', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.INFOTEC_SERVIZI_UNKNOWN_NUMBER ?? 'ZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
