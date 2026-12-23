import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const { BUDBEE_TRACKING_NUMBER, BUDBEE_TRACKING_URL } = process.env;

describe('Budbee live tracking', () => {
  // The first public sample, unless another parcel is given.
  it('reads a parcel by its number alone', async () => {
    const answer = await createTracker({ providers: [] }).track({ carrier: 'budbee', number: BUDBEE_TRACKING_NUMBER ?? numbers.records[0]!.number });
    expect(answer).toMatchObject({ carrier: 'budbee', source: 'budbee' });
    expect(answer.result.current_stage).toBeTruthy();
    for (const field of ['receiver_name', 'receiver_address']) expect(answer.result).not.toHaveProperty(field);
  });

  it('reads an ID Budbee does not know as unknown', async () => {
    const direct = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(direct.track({ number: '0'.repeat(13) })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  });

  it.skipIf(!BUDBEE_TRACKING_NUMBER || !BUDBEE_TRACKING_URL)('retrieves the history from the supplied link', async () => {
    const answer = await createTracker({ providers: [] }).track({ carrier: 'budbee', number: BUDBEE_TRACKING_NUMBER!, trackingUrl: BUDBEE_TRACKING_URL! });
    expect(answer).toMatchObject({ carrier: 'budbee', source: 'budbee' });
    expect(answer.result.current_stage).toBeTruthy();
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every(event => event.time && event.description)).toBe(true);
  });
});
