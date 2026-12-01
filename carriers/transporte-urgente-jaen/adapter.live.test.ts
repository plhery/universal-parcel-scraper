import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.TRANSPORTE_URGENTE_JAEN_TRACKING_NUMBER;
const unknown = process.env.TRANSPORTE_URGENTE_JAEN_UNKNOWN_NUMBER;
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Transporte Urgente Jaén live retrieval', () => {
  it.skipIf(!positive)('reads the history on wall clocks', async () => {
    const result = await direct().track({ number: positive! }, { budgetMs: 30_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && event.provider_code && event.local_time && !event.time)).toBe(true);
  }, 45_000);
  it.skipIf(!unknown)('reads a number the tenant does not hold as not found', async () => {
    await expect(direct().track({ number: unknown! }, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
