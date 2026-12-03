import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Atlas Air live retrieval', () => {
  for (const [carrier, variable] of [['atlas-air-cargo', 'ATLAS_AIR_CARGO_TRACKING_NUMBER'], ['polar-air-cargo', 'POLAR_AIR_CARGO_TRACKING_NUMBER']] as const) {
    it.skipIf(!process.env[variable])(`retrieves the statuses of a ${carrier} air waybill with providers disabled`, async () => {
      const answer = await createTracker({ providers: [] }).track({ number: process.env[variable]!, carrier });
      expect(answer).toMatchObject({ carrier, source: carrier });
      expect(answer.attempts[0]).toMatchObject({ source: carrier, kind: 'ok' });
      expect(answer.result.events.length).toBeGreaterThan(0);
    }, 45_000);
  }

  it('reads an unknown air waybill as not found', async () => {
    await expect(direct().track({ number: process.env.ATLAS_AIR_CARGO_UNKNOWN_NUMBER ?? '403-98765435' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
