import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('E-Suda live retrieval', () => {
  it.skipIf(!process.env.E_SUDA_TRACKING_NUMBER)('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.E_SUDA_TRACKING_NUMBER!, carrier: 'e-suda' });
    expect(answer).toMatchObject({ carrier: 'e-suda', source: 'e-suda' });
    expect(answer.attempts[0]).toMatchObject({ source: 'e-suda', kind: 'ok' });
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.E_SUDA_UNKNOWN_NUMBER ?? 'ES2099000000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
