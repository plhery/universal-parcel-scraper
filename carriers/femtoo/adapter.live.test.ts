import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Femtoo live retrieval', () => {
  it.skipIf(!process.env.FEMTOO_TRACKING_NUMBER)('retrieves the order history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.FEMTOO_TRACKING_NUMBER!, carrier: 'femtoo' });
    expect(answer).toMatchObject({ carrier: 'femtoo', source: 'femtoo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'femtoo', kind: 'ok' });
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.FEMTOO_UNKNOWN_NUMBER ?? 'FT2099000000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
