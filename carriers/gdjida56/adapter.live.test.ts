import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The public sample, unless another is given.
const NUMBER = process.env.GDJIDA56_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('Jida Logistics live retrieval', () => {
  it('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'gdjida56' });
    expect(answer).toMatchObject({ carrier: 'gdjida56', source: 'gdjida56' });
    expect(answer.attempts[0]).toMatchObject({ source: 'gdjida56', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && /^\d{4}-\d{2}-\d{2}/.test(event.local_time ?? ''))).toBe(true);
    expect(JSON.stringify(answer.result.events)).not.toMatch(/签收人/);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    // Ten digits, outside the firm's seven-digit waybills.
    const unknown = process.env.GDJIDA56_UNKNOWN_NUMBER ?? '2000000017';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
