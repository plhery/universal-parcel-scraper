import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('COT Encomiendas live retrieval', () => {
  it.skipIf(!process.env.COT_UY_TRACKING_NUMBER)('retrieves the movements of the requested code with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.COT_UY_TRACKING_NUMBER!, carrier: 'cot-uy' });
    expect(answer).toMatchObject({ carrier: 'cot-uy', source: 'cot-uy' });
    expect(answer.attempts[0]).toMatchObject({ source: 'cot-uy', kind: 'ok' });
    expect(answer.result.events?.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown code as not found', async () => {
    await expect(direct().track({ number: process.env.COT_UY_UNKNOWN_NUMBER ?? 'COTEX000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
