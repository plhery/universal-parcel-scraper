import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('iBuy Logistics live retrieval', () => {
  it.skipIf(!process.env.IBUY_LOGISTICS_TRACKING_NUMBER)('retrieves the history of the requested waybill with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.IBUY_LOGISTICS_TRACKING_NUMBER!, carrier: 'ibuy-logistics' });
    expect(answer).toMatchObject({ carrier: 'ibuy-logistics', source: 'ibuy-logistics' });
    expect(answer.attempts[0]).toMatchObject({ source: 'ibuy-logistics', kind: 'ok' });
    const events = answer.result.events;
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.description).toBeTruthy();
    expect(events.some((event) => String(event.time).endsWith('+08:00') && event.time_zone === 'Asia/Shanghai')).toBe(true);
    expect(answer.result.last_update).toBeTruthy();
  }, 45_000);

  it.skipIf(!process.env.IBUY_LOGISTICS_UNKNOWN_NUMBER)('reports a waybill it does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.IBUY_LOGISTICS_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
