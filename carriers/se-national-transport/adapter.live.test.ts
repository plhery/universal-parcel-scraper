import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ fetcher: fetch, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

// No public SE National consignment is known: one is given outside the repository.
const number = process.env.SE_NATIONAL_TRANSPORT_TRACKING_NUMBER;

describe('SE National live retrieval', () => {
  it.skipIf(!number)('retrieves the history of the requested consignment', async () => {
    const result = await direct().track({ number: number! });
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && (event.time || event.local_time))).toBe(true);
    for (const field of ['receiver_address', 'receiver_name', 'signed_by']) expect(result).not.toHaveProperty(field);
  }, 45_000);

  it('reads a made-up number as inconclusive, not as a missing consignment', async () => {
    await expect(direct().track({ number: process.env.SE_NATIONAL_TRANSPORT_UNKNOWN_NUMBER ?? 'ZQXTEST0017' }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 45_000);
});
