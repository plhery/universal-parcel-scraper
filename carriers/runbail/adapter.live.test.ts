import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// Kuaidi100's public test number, unless another is set outside the repository.
const NUMBER = process.env.RUNBAIL_TRACKING_NUMBER ?? numbers.records[0]!.number;
const UNKNOWN = process.env.RUNBAIL_UNKNOWN_NUMBER ?? 'A000000000000017';

describe('Runbai live retrieval', () => {
  it('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER, carrier: 'runbail' });
    expect(answer).toMatchObject({ carrier: 'runbail', source: 'runbail' });
    expect(answer.attempts[0]).toMatchObject({ source: 'runbail', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Rows in China read on the tracker's Beijing clock, none still ahead of the lookup; rows abroad keep their wall clocks.
    expect(answer.result.events.every((event) => event.description && (event.time ? Date.parse(event.time) <= Date.now() : event.local_time))).toBe(true);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
