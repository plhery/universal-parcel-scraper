import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SWISS WorldCargo live retrieval', () => {
  it.skipIf(!process.env.SWISS_WORLDCARGO_TRACKING_NUMBER)('reads the stations and flights of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SWISS_WORLDCARGO_TRACKING_NUMBER!, carrier: 'swiss-worldcargo' });
    expect(answer).toMatchObject({ carrier: 'swiss-worldcargo', source: 'swiss-worldcargo' });
    expect(answer.attempts[0]).toMatchObject({ source: 'swiss-worldcargo', kind: 'ok' });
    expect(answer.result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider_code: expect.stringMatching(/^[A-Z]{3,4}$/), location: expect.stringMatching(/^[A-Z]{3}$/) }),
    ]));
  }, 45_000);

  it('answers a waybill without a booking as not found', async () => {
    await expect(direct().track({ number: process.env.SWISS_WORLDCARGO_UNKNOWN_NUMBER ?? '724-99999900' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
