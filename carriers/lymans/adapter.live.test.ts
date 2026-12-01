import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('LYMANS Courier Logistic live retrieval', () => {
  it.skipIf(!process.env.LYMANS_TRACKING_NUMBER)('retrieves the history of the requested number with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.LYMANS_TRACKING_NUMBER!, carrier: 'lymans' });
    expect(answer).toMatchObject({ carrier: 'lymans', source: 'lymans' });
    expect(answer.attempts[0]).toMatchObject({ source: 'lymans', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
    // Every scan has wording and its event number.
    expect(answer.result.events.every((event) => event.description && event.provider_code && (event.time || event.local_time))).toBe(true);
  }, 45_000);

  it.skipIf(!process.env.LYMANS_TRACKING_NUMBER)('recognizes the requested number', async () => {
    await expect(direct().recognize!(process.env.LYMANS_TRACKING_NUMBER!)).resolves.toMatchObject({ known: true });
  }, 45_000);

  it('reads an unknown number as not found', async () => {
    await expect(direct().track({ number: process.env.LYMANS_UNKNOWN_NUMBER ?? 'ZZLYMANS0017' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
