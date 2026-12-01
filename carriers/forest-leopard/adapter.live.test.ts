import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Forest Leopard live retrieval', () => {
  it.skipIf(!process.env.FOREST_LEOPARD_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.FOREST_LEOPARD_TRACKING_NUMBER!, carrier: 'forest-leopard' });
    expect(answer).toMatchObject({ carrier: 'forest-leopard', source: 'forest-leopard' });
    expect(answer.attempts[0]).toMatchObject({ source: 'forest-leopard', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.FOREST_LEOPARD_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.FOREST_LEOPARD_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
