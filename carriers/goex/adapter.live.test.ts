import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// A made-up waybill the tracker holds nothing under, unless another is given.
const UNKNOWN = process.env.GOEX_UNKNOWN_NUMBER ?? 'GX99000025NZ';

describe('Shianda Express live retrieval', () => {
  it.skipIf(!process.env.GOEX_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GOEX_TRACKING_NUMBER!, carrier: 'goex' });
    expect(answer).toMatchObject({ carrier: 'goex', source: 'goex' });
    expect(answer.attempts[0]).toMatchObject({ source: 'goex', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
