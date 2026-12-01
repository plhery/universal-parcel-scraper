import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.PANSTAR_EXPRESS_TRACKING_NUMBER;
// A bill no forwarder issues, unless another is given.
const unknown = process.env.PANSTAR_EXPRESS_UNKNOWN_NUMBER ?? 'PIEXTEST0051';
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('PanStar International Express live retrieval', () => {
  it.skipIf(!positive)('reads the bill’s rows on their wall clocks', async () => {
    const result = await direct().track({ number: positive! }, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it('reads a bill PanStar does not hold as not found', async () => {
    await expect(direct().track({ number: unknown }, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
