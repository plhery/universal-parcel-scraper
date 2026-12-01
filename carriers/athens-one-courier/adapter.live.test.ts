import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.ATHENS_ONE_COURIER_TRACKING_NUMBER;
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Athens One Courier live retrieval', () => {
  it.skipIf(!positive)('reads the history on Athens wall clocks', async () => {
    const result = await direct().track({ number: positive! }, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    for (const event of result.events!) expect(event).toMatchObject({ local_time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/) });
  }, 45_000);

  it('reads a voucher the search does not find as inconclusive', async () => {
    await expect(direct().track({ number: process.env.ATHENS_ONE_COURIER_UNKNOWN_NUMBER ?? 'PGTEST0007' }, { budgetMs: 30_000 }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  }, 45_000);
});
