import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Fardar Express Domestic live retrieval', () => {
  it.skipIf(!process.env.FARDAR_EXPRESS_LK_TRACKING_NUMBER)('retrieves the status of the requested tracking id with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.FARDAR_EXPRESS_LK_TRACKING_NUMBER!, carrier: 'fardar-express-lk' });
    expect(answer).toMatchObject({ carrier: 'fardar-express-lk', source: 'fardar-express-lk' });
    expect(answer.attempts[0]).toMatchObject({ source: 'fardar-express-lk', kind: 'ok' });
    expect(answer.result.events).toHaveLength(1);
    const [event] = answer.result.events;
    expect(event!.description).toBeTruthy();
    expect(String(event!.time)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);
    expect(answer.result.last_update).toBe(event!.time);
  }, 45_000);

  it.skipIf(!process.env.FARDAR_EXPRESS_LK_UNKNOWN_NUMBER)('reports a tracking id it does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.FARDAR_EXPRESS_LK_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
