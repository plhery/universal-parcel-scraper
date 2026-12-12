import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pickupp Singapore live retrieval', () => {
  it.skipIf(!process.env.PICKUPP_SG_TRACKING_NUMBER)('retrieves the timeline of the requested order with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.PICKUPP_SG_TRACKING_NUMBER!, carrier: 'pickupp-sg' });
    expect(answer).toMatchObject({ carrier: 'pickupp-sg', source: 'pickupp-sg' });
    expect(answer.attempts[0]).toMatchObject({ source: 'pickupp-sg', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every entry has its label, its action code and an instant with the offset the gateway states.
    expect(answer.result.events.every((event) => event.description && event.provider_code && /(?:Z|[+-]\d{2}:\d{2})$/.test(String(event.time)))).toBe(true);
    expect(answer.result.status).not.toBe('unknown');
  }, 45_000);

  it('reads an order the gateway does not hold as not found', async () => {
    await expect(direct().track({ number: process.env.PICKUPP_SG_UNKNOWN_NUMBER ?? 'PU000000000019SG' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
