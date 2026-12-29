import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';

const direct = () => adapter({ recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const corpus = JSON.parse(readFileSync(new URL('./numbers.json', import.meta.url), 'utf8')) as { records: { number: string }[] };
// The example number the tracking form prints, a delivered parcel, unless another is given outside the repository.
const NUMBER = process.env.GLOBAL_EXPRESS_TZ_TRACKING_NUMBER ?? corpus.records[0]!.number;
// Numbers run in sequence, so a not-found check through the adapter needs a real number the tracker does not hold.
const UNKNOWN = process.env.GLOBAL_EXPRESS_TZ_UNKNOWN_NUMBER;
// A public China Post sample, which the tracker answers with its unknown-number message.
const chinaPost = JSON.parse(readFileSync(new URL('../china-post/numbers.json', import.meta.url), 'utf8')) as { records: { number: string }[] };
const FOREIGN = chinaPost.records.find((record) => /^L[A-Z]\d{9}CN$/.test(record.number))!.number;

describe('Global Express Logistics live retrieval', () => {
  it('retrieves the history of the requested parcel', async () => {
    const result = await direct().track({ number: NUMBER });
    expect(result.events!.length).toBeGreaterThan(0);
    expect(result.events!.every((event) => event.description && /Z$|[+-]\d{2}:\d{2}$/.test(String(event.time)))).toBe(true);
  }, 45_000);

  it('still answers a number it does not hold with HTTP 404 and a message naming it', async () => {
    const response = await fetch(`${LOOKUP}${FOREIGN}`, { headers: { Accept: 'application/json', Referer: PAGE } });
    expect(response.status, `The lookup answered with HTTP ${response.status}`).toBe(404);
    const body = await response.json() as { message?: string };
    expect(body.message).toMatch(new RegExp(`could not find a parcel with tracking number ${FOREIGN}\\b`, 'i'));
  }, 45_000);

  it.skipIf(!UNKNOWN)('reads a number the tracker does not hold as not found', async () => {
    await expect(direct().track({ number: UNKNOWN! })).rejects.toMatchObject({ kind: 'not_found' });
  }, 45_000);
});
