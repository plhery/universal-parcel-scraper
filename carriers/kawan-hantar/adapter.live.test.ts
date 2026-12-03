import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public sample is known, so the found case needs a consignment from outside Git.
const NUMBER = process.env.KAWAN_HANTAR_TRACKING_NUMBER;

describe('Kawan Hantar live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the requested consignment with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: NUMBER!, carrier: 'kawan-hantar' });
    expect(answer).toMatchObject({ carrier: 'kawan-hantar', source: 'kawan-hantar' });
    expect(answer.attempts[0]).toMatchObject({ source: 'kawan-hantar', kind: 'ok' });
    const { result } = answer;
    expect(result.provider_code).toMatch(/^\d{1,4}$/);
    // Scans at the instant the platform wrote them, none in the future.
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events.every((event) => event.provider_code && event.time?.endsWith('Z') && Date.parse(event.time) <= Date.now())).toBe(true);
  });

  it('reads an unknown consignment as not found', async () => {
    await expect(direct().track({ number: process.env.KAWAN_HANTAR_UNKNOWN_NUMBER ?? 'KH9900001' })).rejects.toMatchObject({ kind: 'not_found' });
  });
});
