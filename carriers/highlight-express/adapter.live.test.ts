import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Highlight Express live retrieval', () => {
  it.skipIf(!process.env.HIGHLIGHT_EXPRESS_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.HIGHLIGHT_EXPRESS_TRACKING_NUMBER!, carrier: 'highlight-express' });
    expect(answer).toMatchObject({ carrier: 'highlight-express', source: 'highlight-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'highlight-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.HIGHLIGHT_EXPRESS_UNKNOWN_NUMBER ?? 'HL0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
