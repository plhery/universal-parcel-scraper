import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

// TUPAQ_TRACKING_NUMBER=<number> TUPAQ_UNKNOWN_NUMBER=<number> npm run test:carriers:live -- carriers/tupaq
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tupaq Courier live retrieval', () => {
  it.skipIf(!process.env.TUPAQ_TRACKING_NUMBER)('reads the dated scans of the requested number with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TUPAQ_TRACKING_NUMBER!, carrier: 'tupaq' });
    expect(answer).toMatchObject({ carrier: 'tupaq', source: 'tupaq' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tupaq', kind: 'ok' });
    expect(answer.result.events.every(event => event.local_time && event.description)).toBe(true);
  }, 45_000);

  it('reads the page\'s invalid-number notice as not found', async () => {
    await expect(direct().track({ number: process.env.TUPAQ_UNKNOWN_NUMBER ?? 'TQ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
