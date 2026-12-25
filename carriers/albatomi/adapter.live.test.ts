import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Albatomi live retrieval', () => {
  it('reads an unknown AWB as not found', async () => {
    await expect(direct().track({ number: process.env.ALBATOMI_UNKNOWN_NUMBER ?? 'ZZ9837465012738' })).rejects.toMatchObject({ kind: 'not_found' });
  }, 30_000);
});
