import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Oxperta Express live retrieval', () => {
  it.skipIf(!process.env.OXPERTA_EXPRESS_TRACKING_NUMBER)('reads the requested shipment’s scans with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.OXPERTA_EXPRESS_TRACKING_NUMBER!, carrier: 'oxperta-express' });
    expect(answer).toMatchObject({ carrier: 'oxperta-express', source: 'oxperta-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'oxperta-express', kind: 'ok' });
    expect(answer.result.events?.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.OXPERTA_EXPRESS_UNKNOWN_NUMBER ?? 'OXZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
