import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Zajel live retrieval', () => {
  it.skipIf(!process.env.ZAJEL_TRACKING_NUMBER)('retrieves the history of the requested air waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.ZAJEL_TRACKING_NUMBER!, carrier: 'zajel' });
    expect(answer).toMatchObject({ carrier: 'zajel', source: 'zajel' });
    expect(answer.attempts[0]).toMatchObject({ source: 'zajel', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(String(event.local_time)).toMatch(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/);
    }
    expect(JSON.stringify(answer.result)).not.toMatch(/"(?:sender|receiver|receivedBy|signatureImage)"/);
  }, 45_000);

  it.skipIf(!process.env.ZAJEL_UNKNOWN_NUMBER)('reports an air waybill neither service holds as not found', async () => {
    await expect(direct().track({ number: process.env.ZAJEL_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
