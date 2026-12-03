import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jakeluyhtiö Suomi live retrieval', () => {
  it.skipIf(!process.env.JAKELUYHTIO_SUOMI_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.JAKELUYHTIO_SUOMI_TRACKING_NUMBER!, carrier: 'jakeluyhtio-suomi' });
    expect(answer).toMatchObject({ carrier: 'jakeluyhtio-suomi', source: 'jakeluyhtio-suomi' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jakeluyhtio-suomi', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.JAKELUYHTIO_SUOMI_UNKNOWN_NUMBER ?? 'JYSZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
