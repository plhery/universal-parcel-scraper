import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Optimus Courier live retrieval', () => {
  it.skipIf(!process.env.OPTIMUS_COURIER_TRACKING_NUMBER)('retrieves the history of the requested AWB with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.OPTIMUS_COURIER_TRACKING_NUMBER!, carrier: 'optimus-courier' });
    expect(answer).toMatchObject({ carrier: 'optimus-courier', source: 'optimus-courier' });
    expect(answer.attempts[0]).toMatchObject({ source: 'optimus-courier', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown AWB as not found', async () => {
    await expect(direct().track({ number: process.env.OPTIMUS_COURIER_UNKNOWN_NUMBER ?? '9000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
