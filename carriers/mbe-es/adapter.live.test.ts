import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };

const tracker = () => createTracker({ providers: [], trawlUrl: process.env.FLARESOLVERR_URL });
// The public sample, unless another code is given.
const NUMBER = process.env.MBE_ES_TRACKING_NUMBER ?? numbers.records[0]!.number;

describe('MBE Spain live retrieval', () => {
  it('retrieves the history of the requested code with providers disabled', async () => {
    const answer = await tracker().track({ number: NUMBER, carrier: 'mbe-es' });
    expect(answer).toMatchObject({ carrier: 'mbe-es', source: 'mbe-es' });
    expect(answer.attempts[0]).toMatchObject({ source: 'mbe-es', kind: 'ok' });
    expect(answer.result.current_stage).toBeTruthy();
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan has its wording and its wall clock, or its instant: SEUR's, and one whose place gives its zone.
    expect(answer.result.events.every(event => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?$/.test(String(event.time ?? event.local_time)))).toBe(true);
  }, 90_000);

  it.skipIf(!process.env.MBE_ES_UNKNOWN_NUMBER || !process.env.FLARESOLVERR_URL)('reads an unknown code as not found', async () => {
    await expect(tracker().track({ number: process.env.MBE_ES_UNKNOWN_NUMBER!, carrier: 'mbe-es' }))
      .rejects.toMatchObject({ attempts: [expect.objectContaining({ source: 'mbe-es', kind: 'not_found' })] });
  }, 90_000);

  it('reads the hub, or meets Akamai’s refusal or the page, without the browser service', async () => {
    const direct = adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    const answer = await direct.track({ number: NUMBER }).catch((error: unknown) => error);
    expect(answer).toSatisfy(value => (value as { kind?: string }).kind === 'challenge' || Array.isArray((value as { events?: unknown }).events));
  }, 30_000);
});
