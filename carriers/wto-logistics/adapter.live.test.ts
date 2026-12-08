import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('WTO Logistics live retrieval', () => {
  it.skipIf(!process.env.WTO_LOGISTICS_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.WTO_LOGISTICS_TRACKING_NUMBER!, carrier: 'wto-logistics' });
    expect(answer).toMatchObject({ carrier: 'wto-logistics', source: 'wto-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'wto-logistics', kind: 'ok' });
    const events = answer.result.events;
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.description).toBeTruthy();
      expect(String(event.time)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
    }
    expect(answer.result.last_update).toBe(events[0]!.time);
  }, 45_000);

  it.skipIf(!process.env.WTO_LOGISTICS_UNKNOWN_NUMBER)('reports a waybill it does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.WTO_LOGISTICS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
