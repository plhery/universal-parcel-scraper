import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('TDV Group live retrieval', () => {
  it.skipIf(!process.env.TDV_GROUP_TRACKING_NUMBER)('reads the requested expedition’s steps with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.TDV_GROUP_TRACKING_NUMBER!, carrier: 'tdv-group' });
    expect(answer).toMatchObject({ carrier: 'tdv-group', source: 'tdv-group' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tdv-group', kind: 'ok' });
    expect(answer.result.events?.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown expedition code as not found', async () => {
    await expect(direct().track({ number: process.env.TDV_GROUP_UNKNOWN_NUMBER ?? 'TDVZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
