import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

// CARIBE_PACK_TRACKING_NUMBER=<number> CARIBE_PACK_UNKNOWN_NUMBER=<number> npm run test:carriers:live -- carriers/caribe-pack
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Caribe Pack live retrieval', () => {
  it.skipIf(!process.env.CARIBE_PACK_TRACKING_NUMBER)('reads the dated scans of the requested number with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CARIBE_PACK_TRACKING_NUMBER!, carrier: 'caribe-pack' });
    expect(answer).toMatchObject({ carrier: 'caribe-pack', source: 'caribe-pack' });
    expect(answer.attempts[0]).toMatchObject({ source: 'caribe-pack', kind: 'ok' });
    expect(answer.result.events.every(event => event.local_time && event.description)).toBe(true);
  }, 45_000);

  it('reads the page\'s invalid-number notice as not found', async () => {
    await expect(direct().track({ number: process.env.CARIBE_PACK_UNKNOWN_NUMBER ?? 'CP0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
