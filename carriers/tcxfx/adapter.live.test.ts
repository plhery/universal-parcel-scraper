import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.TCXFX_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Zhengxin Xiaofeixia live retrieval', () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'tcxfx' });
    expect(answer).toMatchObject({ carrier: 'tcxfx', source: 'tcxfx' });
    expect(answer.attempts[0]).toMatchObject({ source: 'tcxfx', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 40_000);

  it('reads an unknown number as not found', async () => {
    // Eleven digits: the firm's waybills run in sequence, so an invented twelve-digit number can be a real one.
    const unknown = process.env.TCXFX_UNKNOWN_NUMBER ?? '31415926535';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 40_000);
});
