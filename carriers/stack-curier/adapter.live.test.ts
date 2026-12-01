import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.STACK_CURIER_TRACKING_NUMBER;
const unknown = process.env.STACK_CURIER_UNKNOWN_NUMBER;
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Stack Curier live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await direct().track({ number: positive! }, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads an AWB the courier does not hold as not found', async () => {
    await expect(direct().track({ number: unknown! }, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
