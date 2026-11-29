import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.GYJJWL_TRACKING_NUMBER ?? numbers.records[1]!.number;

describe('Guiyang Jiaji Transport live retrieval', () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'gyjjwl' });
    expect(answer).toMatchObject({ carrier: 'gyjjwl', source: 'gyjjwl' });
    expect(answer.attempts[0]).toMatchObject({ source: 'gyjjwl', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    // An invented number out of the firm's all-digit shape.
    const unknown = process.env.GYJJWL_UNKNOWN_NUMBER ?? 'ZZ0000000000';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
