import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public sample exists, so the history check needs a number from outside the repository.
const NUMBER = process.env.XHF56_TRACKING_NUMBER;

describe('Xinhongfu Logistics live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the waybill history with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER!, carrier: 'xhf56' });
    expect(answer).toMatchObject({ carrier: 'xhf56', source: 'xhf56' });
    expect(answer.attempts[0]).toMatchObject({ source: 'xhf56', kind: 'ok' });
    const { result } = answer;
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.description && event.local_time)).toBe(true);
  }, 45_000);

  it('reads an unknown waybill as not found', async () => {
    const unknown = process.env.XHF56_UNKNOWN_NUMBER ?? '1999999999';
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
