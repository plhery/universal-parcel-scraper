import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const number = (process.env.DPD_AR_TRACKING_NUMBER ?? '').trim();
// An invented number of DPD's shape, which the Argentine unit does not know.
const unknown = (process.env.DPD_AR_UNKNOWN_NUMBER ?? '05212345678901').trim();
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DPD Argentina live guest tracking', () => {
  it.runIf(Boolean(number))('returns the requested Argentine parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number, carrier: 'dpd-ar' });
    expect(answer).toMatchObject({ carrier: 'dpd-ar', source: 'dpd-ar' });
    expect(answer.attempts[0]).toMatchObject({ source: 'dpd-ar', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.tracking_url).toContain('/ar/mydpd/');
  }, 60_000);

  it('reads an invented number as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
