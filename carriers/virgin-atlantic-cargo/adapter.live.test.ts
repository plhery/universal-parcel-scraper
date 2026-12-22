import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Virgin Atlantic Cargo live retrieval', () => {
  it('knows the waybill its tracking guide shows', async () => {
    await expect(direct().recognize!('932-73889480')).resolves.toMatchObject({ known: true });
  }, 30_000);

  it.skipIf(!process.env.VIRGIN_ATLANTIC_CARGO_TRACKING_NUMBER)('reads the stations and flights of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.VIRGIN_ATLANTIC_CARGO_TRACKING_NUMBER!, carrier: 'virgin-atlantic-cargo' });
    expect(answer).toMatchObject({ carrier: 'virgin-atlantic-cargo', source: 'virgin-atlantic-cargo' });
    expect(answer.result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider_code: expect.stringMatching(/^[A-Z]{3,4}$/), location: expect.stringMatching(/^[A-Z]{3}$/) }),
    ]));
  }, 45_000);

  it('answers a waybill without a booking as not found', async () => {
    await expect(direct().track({ number: '932-99999992' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
