import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Cosmart Cargo live retrieval', () => {
  it.skipIf(!process.env.COSMART_CARGO_TRACKING_NUMBER)('retrieves the job history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.COSMART_CARGO_TRACKING_NUMBER!, carrier: 'cosmart-cargo' });
    expect(answer).toMatchObject({ carrier: 'cosmart-cargo', source: 'cosmart-cargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'cosmart-cargo', kind: 'ok' });
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.COSMART_CARGO_UNKNOWN_NUMBER ?? 'HZ2099000000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
