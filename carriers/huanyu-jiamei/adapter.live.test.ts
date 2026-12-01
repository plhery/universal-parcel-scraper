import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Huanyu Jiamei live retrieval', () => {
  it.skipIf(!process.env.HUANYU_JIAMEI_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HUANYU_JIAMEI_TRACKING_NUMBER!, carrier: 'huanyu-jiamei' });
    expect(answer).toMatchObject({ carrier: 'huanyu-jiamei', source: 'huanyu-jiamei' });
    expect(answer.attempts[0]).toMatchObject({ source: 'huanyu-jiamei', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every row keeps its wall clock: the record does not say which zone a row abroad is on.
    expect(answer.result.events.every((event) => event.description
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.HUANYU_JIAMEI_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.HUANYU_JIAMEI_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
