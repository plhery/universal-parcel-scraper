import { describe, expect, it } from 'vitest';
import { adapter } from './adapter.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';

const instance = () => adapter({ fetcher: fetch, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });

// The app API's host serves Japan only: from elsewhere it answers every request, its root included and with or
// without the key, with Akamai's 403 Access Denied page.
async function edgeRefusesThisNetwork(): Promise<boolean> {
  const response = await fetch('https://www.e-service.sagawa-exp.co.jp/', {
    headers: { 'User-Agent': 'okhttp/3.10.0' }, redirect: 'manual', signal: AbortSignal.timeout(15_000),
  });
  return response.status === 403 && /<title>\s*Access Denied/i.test(await response.text());
}

const outsideJapan = await edgeRefusesThisNetwork();

describe('Sagawa Express live widget', () => {
  it.skipIf(outsideJapan)('answers a well-formed unknown waybill with a clean not-found', async () => {
    await expect(instance().track({ number: '399999999980' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it.skipIf(!outsideJapan)('reports the edge\'s refusal outside Japan as a challenge, never as a missing parcel', async () => {
    await expect(instance().track({ number: '399999999980' })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it.skipIf(!process.env.SAGAWA_TRACKING_NUMBER || outsideJapan)('reads the current state of a real waybill without history or times', async () => {
    const result = await instance().track({ number: process.env.SAGAWA_TRACKING_NUMBER! });
    expect(result).toMatchObject({ summary_only: true, events: [], last_update: null, expected_delivery: null, timezone: 'Asia/Tokyo' });
    expect(result.provider_code).toMatch(/^\d{4}$/);
    expect(typeof result.last_status_text === 'string' || result.last_status_text === null).toBe(true);
  });
});
