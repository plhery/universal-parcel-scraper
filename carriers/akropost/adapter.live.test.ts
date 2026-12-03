import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Akropost live retrieval', () => {
  it.skipIf(!process.env.AKROPOST_TRACKING_NUMBER)('reads the current status of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.AKROPOST_TRACKING_NUMBER!, carrier: 'akropost' });
    expect(answer).toMatchObject({ carrier: 'akropost', source: 'akropost', result: { summary_only: true } });
    expect(answer.attempts[0]).toMatchObject({ source: 'akropost', kind: 'ok' });
    expect(answer.result.events).toHaveLength(1);
  }, 45_000);

  it('reads an unknown barcode as not found', async () => {
    await expect(direct().track({ number: process.env.AKROPOST_UNKNOWN_NUMBER ?? 'AKZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
