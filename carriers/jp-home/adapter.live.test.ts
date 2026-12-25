import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import others from '../rhenus-de/numbers.json' with { type: 'json' };
import { adapter } from './adapter.js';

const NUMBER = process.env.JP_HOME_TRACKING_NUMBER;
const POSTCODE = process.env.JP_HOME_POSTCODE;

describe('JP HOME live retrieval', () => {
  it.skipIf(!NUMBER || !POSTCODE)('retrieves the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER!, carrier: 'jp-home', postcode: POSTCODE });
    expect(answer).toMatchObject({ carrier: 'jp-home', source: 'jp-home' });
    expect(answer.result.current_stage).toBeTruthy();
  }, 30_000);

  it("reads another carrier's order as inconclusive, as a wrong postcode is", async () => {
    const direct = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(direct.track({ number: others.records[0]!.number, postcode: '75001' }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 30_000);
});
