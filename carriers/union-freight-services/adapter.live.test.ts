import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const positive = process.env.UNION_FREIGHT_SERVICES_TRACKING_NUMBER;
const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Union Freight Services live retrieval', () => {
  it.skipIf(!positive)('reads a waybill bound to the whole number', async () => {
    const result = await direct().track({ number: positive! }, { budgetMs: 20_000 });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every(event => event.local_time && event.description)).toBe(true);
  }, 30_000);

  it('reads a made-up waybill as not found', async () => {
    await expect(direct().track({ number: 'ZZ40404' }, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
