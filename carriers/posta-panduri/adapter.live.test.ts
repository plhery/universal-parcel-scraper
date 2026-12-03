import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Poșta Panduri live retrieval', () => {
  it.skipIf(!process.env.POSTA_PANDURI_TRACKING_NUMBER)('retrieves the history of the requested AWB with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.POSTA_PANDURI_TRACKING_NUMBER!, carrier: 'posta-panduri' });
    expect(answer).toMatchObject({ carrier: 'posta-panduri', source: 'posta-panduri' });
    expect(answer.attempts[0]).toMatchObject({ source: 'posta-panduri', kind: 'ok' });
    expect(answer.result.events.length).toBeGreaterThan(0);
  }, 45_000);

  it('reads an unknown AWB as not found', async () => {
    await expect(direct().track({ number: process.env.POSTA_PANDURI_UNKNOWN_NUMBER ?? 'DL0000001LIB' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
