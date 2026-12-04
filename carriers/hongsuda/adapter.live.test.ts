import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('HSD Express live retrieval', () => {
  it.skipIf(!process.env.HONGSUDA_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HONGSUDA_TRACKING_NUMBER!, carrier: 'hongsuda' });
    expect(answer).toMatchObject({ carrier: 'hongsuda', source: 'hongsuda' });
    expect(answer.attempts[0]).toMatchObject({ source: 'hongsuda', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.HONGSUDA_UNKNOWN_NUMBER ?? 'HSD1234567890';
    await expect(direct().track({ number: unknown }, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
