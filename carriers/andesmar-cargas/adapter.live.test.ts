import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Andesmar Cargas live retrieval', () => {
  it.skipIf(!process.env.ANDESMAR_CARGAS_TRACKING_NUMBER)('retrieves the state and history of the requested guide with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ANDESMAR_CARGAS_TRACKING_NUMBER!, carrier: 'andesmar-cargas' });
    expect(answer).toMatchObject({ carrier: 'andesmar-cargas', source: 'andesmar-cargas' });
    expect(answer.attempts[0]).toMatchObject({ source: 'andesmar-cargas', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(String(event.local_time)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    }
  }, 45_000);

  it.skipIf(!process.env.ANDESMAR_CARGAS_UNKNOWN_NUMBER)('keeps a guide the search does not find inconclusive', async () => {
    await expect(direct().track({ number: process.env.ANDESMAR_CARGAS_UNKNOWN_NUMBER! }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  });
});
