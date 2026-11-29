import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.PENGYUNTONG_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Pengyuntong Freight live retrieval', () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'pengyuntong' });
    expect(answer).toMatchObject({ carrier: 'pengyuntong', source: 'pengyuntong' });
    expect(answer.attempts[0]).toMatchObject({ source: 'pengyuntong', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    // An invented number out of the firm's all-digit shape.
    const unknown = process.env.PENGYUNTONG_UNKNOWN_NUMBER ?? 'ZZ0000000000';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
