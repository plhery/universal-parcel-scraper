import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CXC Express live retrieval', () => {
  it.skipIf(!process.env.CXC_EXPRESS_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CXC_EXPRESS_TRACKING_NUMBER!, carrier: 'cxc-express' });
    expect(answer).toMatchObject({ carrier: 'cxc-express', source: 'cxc-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'cxc-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.CXC_EXPRESS_UNKNOWN_NUMBER ?? 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
