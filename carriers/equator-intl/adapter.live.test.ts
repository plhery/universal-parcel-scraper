import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Equator International live retrieval', () => {
  it.skipIf(!process.env.EQUATOR_INTL_TRACKING_NUMBER)('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.EQUATOR_INTL_TRACKING_NUMBER!, carrier: 'equator-intl' });
    expect(answer).toMatchObject({ carrier: 'equator-intl', source: 'equator-intl' });
    expect(answer.attempts[0]).toMatchObject({ source: 'equator-intl', kind: 'ok' });
    expect(answer.result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.EQUATOR_INTL_UNKNOWN_NUMBER ?? 'CD2099000000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
