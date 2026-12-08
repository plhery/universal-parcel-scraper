import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, which the tracker knows as delivered, unless another number is set.
const NUMBER = process.env.LF_EXPRESS_TRACKING_NUMBER || numbers.records[0]!.number;
// A made-up number, which the tracker answers as unknown.
const UNKNOWN = process.env.LF_EXPRESS_UNKNOWN_NUMBER || 'LFEXPR99000025';

describe('LF Express live retrieval', () => {
  it('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'lf-express' });
    expect(answer).toMatchObject({ carrier: 'lf-express', source: 'lf-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'lf-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    if (!process.env.LF_EXPRESS_TRACKING_NUMBER) expect(answer.result.status).toBe('delivered');
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
