import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hongchen Lianyun live retrieval', () => {
  it.skipIf(!process.env.HONGCHEN_LIANYUN_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HONGCHEN_LIANYUN_TRACKING_NUMBER!, carrier: 'hongchen-lianyun' });
    expect(answer).toMatchObject({ carrier: 'hongchen-lianyun', source: 'hongchen-lianyun' });
    expect(answer.attempts[0]).toMatchObject({ source: 'hongchen-lianyun', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.HONGCHEN_LIANYUN_UNKNOWN_NUMBER)('leaves an unknown number inconclusive', async () => {
    await expect(direct().track({ number: process.env.HONGCHEN_LIANYUN_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'indeterminate' });
  }, 30_000);
});
