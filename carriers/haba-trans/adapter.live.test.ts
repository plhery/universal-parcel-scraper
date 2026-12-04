import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import samples from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const sample = process.env.HABA_TRANS_TRACKING_NUMBER ?? samples.records[0]!.number;

describe('Haba Trans Logistique live retrieval', () => {
  it('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: sample, carrier: 'haba-trans' });
    expect(answer).toMatchObject({ carrier: 'haba-trans', source: 'haba-trans' });
    expect(answer.attempts[0]).toMatchObject({ source: 'haba-trans', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.HABA_TRANS_UNKNOWN_NUMBER ?? 'HTL-2020-00001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
