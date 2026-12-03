import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Albatomi live retrieval', () => {
  it.skipIf(!process.env.ALBATOMI_TRACKING_NUMBER)('retrieves the status of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ALBATOMI_TRACKING_NUMBER!, carrier: 'albatomi' });
    expect(answer).toMatchObject({ carrier: 'albatomi', source: 'albatomi' });
    expect(answer.attempts[0]).toMatchObject({ source: 'albatomi', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown AWB as not found', async () => {
    await expect(direct().track({ number: process.env.ALBATOMI_UNKNOWN_NUMBER ?? 'ZZ9837465012738' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
