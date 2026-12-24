import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Spaceship live retrieval', () => {
  it.skipIf(!process.env.SPACESHIP_TRACKING_NUMBER)('retrieves the scans of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.SPACESHIP_TRACKING_NUMBER!, carrier: 'spaceship' });
    expect(answer).toMatchObject({ carrier: 'spaceship', source: 'spaceship' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    expect(answer.result.events.every((event) => event.description && event.provider_code)).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.SPACESHIP_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.SPACESHIP_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
