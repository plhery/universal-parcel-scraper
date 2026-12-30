import { describe, expect, it } from 'vitest';
import { normalizeCarrierResult, type CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { adapter } from './adapter.js';

const instance = () => adapter({ fetcher: fetch, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });

/** Every scan has its wall clock, which its instant, where it has one, keeps; the shown words name no courier's phone. */
function expectScans(result: CarrierResult): void {
  expect(result.events?.length).toBeGreaterThan(0);
  for (const event of result.events!) {
    expect(event.local_time).toMatch(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2})?$/);
    if (event.time) expect(event.time.startsWith(event.local_time!)).toBe(true);
    expect(event.description).not.toMatch(/电话|手机|\d{7,}/);
  }
}

describe('China Post app trace live', () => {
  it.skipIf(!process.env.CHINA_POST_WEB_NUMBER || !process.env.FLARESOLVERR_URL)('reads the identity-bound anonymous web preview', async () => {
    const carrier = adapter({ fetcher: fetch, env: process.env, recorder: NOOP_RECORDER,
      trawl: TrawlClient.fromEnvironment(process.env), browserExecutablePath: null });
    const result = await carrier.track({ number: process.env.CHINA_POST_WEB_NUMBER! }, { budgetMs: 60_000 });
    expectScans(result);
    expect(result.history_truncated).toBe(true);
  });
  it('signs accepted requests and keeps an unused well-formed number inconclusive', async () => {
    // A refused signature would answer as a challenge instead.
    await expect(instance().track({ number: 'LZ000000005CN' })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it.skipIf(!process.env.CHINA_POST_GATED_NUMBER)('reports the phone request for a number the service opens only with it', async () => {
    await expect(instance().track({ number: process.env.CHINA_POST_GATED_NUMBER! }))
      .rejects.toMatchObject({ kind: 'input_required', field: 'recipient verification' });
  });

  it.skipIf(!process.env.CHINA_POST_TRACKING_NUMBER)('returns the newest scans on their own clocks', async () => {
    const result = normalizeCarrierResult(await instance().track({ number: process.env.CHINA_POST_TRACKING_NUMBER! }));
    expectScans(result);
    // Three guest scans, plus the dated acceptance when the history is cut.
    const scans = result.events!.filter((event) => event.provider_code);
    expect(scans.length).toBeLessThanOrEqual(3);
    if (result.events!.length > scans.length) {
      expect(result.history_truncated).toBe(true);
      expect(result.events!.at(-1)).toMatchObject({ description: 'Accepted', stage: 'accepted' });
    }
    expect(result.events?.every((event) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)) && (!event.time || event.time_zone_basis))).toBe(true);
    expect(result.last_update).toBe(result.events![0]!.time ?? null);
    expect(result.current_stage).toEqual(expect.any(String));
  });
});
