import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Vnlin live retrieval', () => {
  it.skipIf(!process.env.VNLIN_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.VNLIN_TRACKING_NUMBER!, carrier: 'vnlin' });
    expect(answer).toMatchObject({ carrier: 'vnlin', source: 'vnlin' });
    expect(answer.attempts[0]).toMatchObject({ source: 'vnlin', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    for (const event of answer.result.events) {
      expect(event.description).toBeTruthy();
      expect(String(event.local_time)).toMatch(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/);
    }
  }, 45_000);

  it.skipIf(!process.env.VNLIN_UNKNOWN_NUMBER)('keeps a waybill without results inconclusive', async () => {
    await expect(direct().track({ number: process.env.VNLIN_UNKNOWN_NUMBER! }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  });
});
