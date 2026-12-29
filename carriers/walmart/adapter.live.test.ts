import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Walmart live retrieval', () => {
  it.skipIf(!process.env.WALMART_TRACKING_NUMBER)('retrieves the history of the requested parcel with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.WALMART_TRACKING_NUMBER!, carrier: 'walmart' });
    expect(answer).toMatchObject({ carrier: 'walmart', source: 'walmart' });
    expect(answer.attempts[0]).toMatchObject({ source: 'walmart', kind: 'ok' });
    // A parcel sent back can have its headline alone.
    expect(answer.result.events.length > 0 || answer.result.summary_only).toBe(true);
    expect(answer.result.events.every((event) => event.description && event.provider_code
      && /^\d{4}-\d{2}-\d{2}/.test(String(event.local_time)))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.WALMART_TRACKING_NUMBER)('recognizes the requested parcel', async () => {
    await expect(direct().recognize!(process.env.WALMART_TRACKING_NUMBER!)).resolves.toMatchObject({ known: true });
  }, 45_000);
});
