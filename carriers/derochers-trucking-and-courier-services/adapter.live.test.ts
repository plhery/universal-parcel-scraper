import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.DEROCHERS_TRUCKING_AND_COURIER_SERVICES_TRACKING_NUMBER;
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DeRochers Trucking & Courier Services live retrieval', () => {
  it.skipIf(!positive)('reads the history on the courier\'s wall clocks', async () => {
    const result = await direct().track({ number: positive! }, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    for (const event of result.events!) expect(event).toMatchObject({ local_time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/) });
  }, 45_000);

  it('reads a made-up order number as not found', async () => {
    await expect(direct().track({ number: 'ZZ40404' }, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
