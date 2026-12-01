import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Groupe Guilbault live retrieval', () => {
  it.skipIf(!process.env.GROUPE_GUILBAULT_TRACKING_NUMBER)('retrieves the history of the requested shipment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.GROUPE_GUILBAULT_TRACKING_NUMBER!, carrier: 'groupe-guilbault' });
    expect(answer).toMatchObject({ carrier: 'groupe-guilbault', source: 'groupe-guilbault' });
    expect(answer.attempts[0]).toMatchObject({ source: 'groupe-guilbault', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it.skipIf(!process.env.GROUPE_GUILBAULT_UNKNOWN_NUMBER)('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.GROUPE_GUILBAULT_UNKNOWN_NUMBER! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
