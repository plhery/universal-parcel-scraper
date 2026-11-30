import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another item is given.
const NUMBER = process.env.BRUNEI_POST_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Brunei Post live retrieval', () => {
  it('retrieves the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'brunei-post' });
    expect(answer).toMatchObject({ carrier: 'brunei-post', source: 'brunei-post' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 30_000);

  it('reads an unused item code as not found', async () => {
    // ZZ is no postal product; the check digit is valid.
    await expect(direct().track({ number: process.env.BRUNEI_POST_UNKNOWN_NUMBER ?? 'ZZ123456785BN' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
