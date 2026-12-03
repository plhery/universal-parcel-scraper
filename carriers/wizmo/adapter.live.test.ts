import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Wizmo live retrieval', () => {
  it.skipIf(!process.env.WIZMO_TRACKING_NUMBER)('retrieves the requested reference with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.WIZMO_TRACKING_NUMBER!, carrier: 'wizmo' });
    expect(answer).toMatchObject({ carrier: 'wizmo', source: 'wizmo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'wizmo', kind: 'ok' });
    // Every event keeps the scan's wall clock or an instant with its offset.
    for (const event of answer.result.events) expect(event.local_time ?? event.time).toEqual(expect.any(String));
  }, 60_000);

  // The tracker takes ten to twenty seconds to answer a reference it does not hold.
  it('reads an unknown reference as not found', async () => {
    await expect(direct().track({ number: process.env.WIZMO_UNKNOWN_NUMBER ?? 'WD0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
