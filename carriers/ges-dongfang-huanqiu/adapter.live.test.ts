import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('GES Dongfang Huanqiu live retrieval', () => {
  it.skipIf(!process.env.GES_DONGFANG_HUANQIU_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GES_DONGFANG_HUANQIU_TRACKING_NUMBER!, carrier: 'ges-dongfang-huanqiu' });
    expect(answer).toMatchObject({ carrier: 'ges-dongfang-huanqiu', source: 'ges-dongfang-huanqiu' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ges-dongfang-huanqiu', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.GES_DONGFANG_HUANQIU_UNKNOWN_NUMBER)('leaves an unknown number inconclusive', async () => {
    await expect(direct().track({ number: process.env.GES_DONGFANG_HUANQIU_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'indeterminate' });
  }, 30_000);
});
