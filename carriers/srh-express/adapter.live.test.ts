import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.SRH_EXPRESS_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('SRH Express live retrieval', () => {
  it('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'srh-express' });
    expect(answer).toMatchObject({ carrier: 'srh-express', source: 'srh-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'srh-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.SRH_EXPRESS_UNKNOWN_NUMBER ?? 'SR990000001';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
