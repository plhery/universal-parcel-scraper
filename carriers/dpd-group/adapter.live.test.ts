import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const number = (process.env.DPD_GROUP_TRACKING_NUMBER ?? '').trim();
// An invented number of DPD's shape, which the guest service does not know.
const unknown = (process.env.DPD_GROUP_UNKNOWN_NUMBER ?? '05212345678901').trim();
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DPD group live guest tracking', () => {
  it.runIf(Boolean(number))('returns the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number, carrier: 'dpd-group' });
    expect(answer).toMatchObject({ carrier: 'dpd-group', source: 'dpd-group' });
    expect(answer.attempts[0]).toMatchObject({ source: 'dpd-group', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 60_000);

  it.runIf(Boolean(number))('recognizes a parcel no DPD unit claims', async () => {
    await expect(direct().recognize!(number)).resolves.toEqual({ known: true });
  }, 60_000);

  it('reads an invented number as not found', async () => {
    await expect(direct().track({ number: unknown })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
