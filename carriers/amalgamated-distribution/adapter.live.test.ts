import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Amalgamated Distribution live retrieval', () => {
  it.skipIf(!process.env.AMALGAMATED_TRACKING_NUMBER)('retrieves the history of the requested consignment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.AMALGAMATED_TRACKING_NUMBER!, carrier: 'amalgamated-distribution' });
    expect(answer).toMatchObject({ carrier: 'amalgamated-distribution', source: 'amalgamated-distribution' });
    expect(answer.attempts[0]).toMatchObject({ source: 'amalgamated-distribution', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan has its wording and an instant on Melbourne's clock, without the signatory or the driver.
    expect(answer.result.events.every((event) => event.description && /\+1[01]:00$/.test(String(event.time)))).toBe(true);
    expect(JSON.stringify(answer.result)).not.toMatch(/base64|Driver:/);
  }, 45_000);

  it.skipIf(!process.env.AMALGAMATED_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.AMALGAMATED_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
