import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another number is given.
const NUMBER = process.env.SVUUM_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Svuum live retrieval', () => {
  it('retrieves the history of the requested delivery with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'svuum' });
    expect(answer).toMatchObject({ carrier: 'svuum', source: 'svuum' });
    expect(answer.attempts[0]).toMatchObject({ source: 'svuum', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    // The company's wall clock, without an offset.
    for (const event of result.events) expect(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time))).toBe(true);
    if (!process.env.SVUUM_TRACKING_NUMBER) expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Παραδόθηκε' });
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.SVUUM_UNKNOWN_NUMBER ?? 'SVZZ00000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
