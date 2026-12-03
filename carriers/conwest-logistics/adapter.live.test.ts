import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// No public number is known, so the history check runs only with one given outside the repository.
const NUMBER = process.env.CONWEST_LOGISTICS_TRACKING_NUMBER;
// A public China Post sample, which Conwest Logistics's tracker does not hold.
const chinaPost = JSON.parse(readFileSync(new URL('../china-post/numbers.json', import.meta.url), 'utf8')) as { records: { number: string }[] };
const UNKNOWN = process.env.CONWEST_LOGISTICS_UNKNOWN_NUMBER ?? chinaPost.records.find((record) => /^L[A-Z]\d{9}CN$/.test(record.number))!.number;

describe('Conwest Logistics live retrieval', () => {
  it.skipIf(!NUMBER)('retrieves the history of the requested parcel', async () => {
    const result = await direct().track({ number: NUMBER! });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
  }, 45_000);

  it('reads a number the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
