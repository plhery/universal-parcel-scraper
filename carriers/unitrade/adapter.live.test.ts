import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// An invented number of Unitrade's own shape, unless another is given.
const UNKNOWN = process.env.UNITRADE_UNKNOWN_NUMBER ?? 'ZZZ0000001ZZ';

describe('Unitrade live retrieval', () => {
  it.skipIf(!process.env.UNITRADE_TRACKING_NUMBER)('retrieves the events of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.UNITRADE_TRACKING_NUMBER!, carrier: 'unitrade' });
    expect(answer).toMatchObject({ carrier: 'unitrade', source: 'unitrade' });
    expect(answer.attempts[0]).toMatchObject({ source: 'unitrade', kind: 'ok' });
    expect(answer.result.events.every((event) => /^\d+$/.test(event.provider_code ?? ''))).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
