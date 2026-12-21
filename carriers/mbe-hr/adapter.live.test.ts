import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A code or a courier's own number: no public page shows one.
const NUMBER = process.env.MBE_HR_TRACKING_NUMBER;

describe('MBE Croatia live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER!, carrier: 'mbe-hr' });
    expect(answer).toMatchObject({ carrier: 'mbe-hr', source: 'mbe-hr' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mbe-hr', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && (event.time || event.local_time))).toBe(true);
  }, 30_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: 'HR0000-0X-0000000000' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
