import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Online Worldwide live retrieval', () => {
  it('retrieves the history of the requested parcel with providers disabled', async () => {
    // The cargo tracking page's placeholder example, a delivered waybill, unless another is set.
    const number = process.env.ONLINE_WORLDWIDE_TRACKING_NUMBER ?? '34392751282';
    const answer = await createTracker({ providers: [] }).track({ number, carrier: 'online-worldwide-logistics' });
    expect(answer).toMatchObject({ carrier: 'online-worldwide-logistics', source: 'online-worldwide-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'online-worldwide-logistics', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as a record without history', async () => {
    await expect(direct().track({ number: process.env.ONLINE_WORLDWIDE_UNKNOWN_NUMBER ?? '99990000017' })).rejects.toMatchObject({ name: 'NoHistoryError' });
  }, 30_000);
});
