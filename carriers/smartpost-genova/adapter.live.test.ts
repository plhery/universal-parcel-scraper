import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Smartpost Genova live retrieval', () => {
  it.skipIf(!process.env.SMARTPOST_GENOVA_TRACKING_NUMBER)('retrieves the history of the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SMARTPOST_GENOVA_TRACKING_NUMBER!, carrier: 'smartpost-genova' });
    expect(answer).toMatchObject({ carrier: 'smartpost-genova', source: 'smartpost-genova' });
    expect(answer.attempts[0]).toMatchObject({ source: 'smartpost-genova', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown barcode as not found', async () => {
    await expect(direct().track({ number: process.env.SMARTPOST_GENOVA_UNKNOWN_NUMBER ?? 'SPG0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
