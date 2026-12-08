import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Viet An Express live retrieval', () => {
  it.skipIf(!process.env.VIET_AN_EXPRESS_TRACKING_NUMBER)('retrieves the history of the requested air waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.VIET_AN_EXPRESS_TRACKING_NUMBER!, carrier: 'viet-an-express' });
    expect(answer).toMatchObject({ carrier: 'viet-an-express', source: 'viet-an-express' });
    expect(answer.attempts[0]).toMatchObject({ source: 'viet-an-express', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(String(event.local_time)).toMatch(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/);
    }
  }, 45_000);

  it.skipIf(!process.env.VIET_AN_EXPRESS_UNKNOWN_NUMBER)('reports an air waybill Viet An does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.VIET_AN_EXPRESS_UNKNOWN_NUMBER! }))
      .rejects.toMatchObject({ kind: 'not_found' });
  });
});
