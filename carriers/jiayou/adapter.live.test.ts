import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A public sample, unless another is given.
const NUMBER = process.env.JIAYOU_TRACKING_NUMBER ?? numbers.records.find((record) => record.evidence === 'public_shipment_report')!.number;

describe('JiaYou Express live retrieval', () => {
  it('reads the picture code and retrieves the history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'jiayou' });
    expect(answer).toMatchObject({ carrier: 'jiayou', source: 'jiayou' });
    expect(answer.attempts[0]).toMatchObject({ source: 'jiayou', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 60_000);

  it('reads an unknown number as not found', async () => {
    const unknown = process.env.JIAYOU_UNKNOWN_NUMBER ?? 'JY00CAA0E999999990';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 60_000);
});
