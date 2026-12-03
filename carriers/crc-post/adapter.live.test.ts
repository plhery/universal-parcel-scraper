import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CRC Post live retrieval', () => {
  it.skipIf(!process.env.CRC_POST_TRACKING_NUMBER)('retrieves the outcome of the requested item with providers disabled', async () => {
    const answer = await createTracker({ providers: [] }).track({ number: process.env.CRC_POST_TRACKING_NUMBER!, carrier: 'crc-post' });
    expect(answer).toMatchObject({ carrier: 'crc-post', source: 'crc-post' });
    expect(answer.attempts[0]).toMatchObject({ source: 'crc-post', kind: 'ok' });
    expect(answer.result.last_status_text).toBeTruthy();
  }, 45_000);

  it('reads an unknown barcode as not found', async () => {
    await expect(direct().track({ number: process.env.CRC_POST_UNKNOWN_NUMBER ?? 'ZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
