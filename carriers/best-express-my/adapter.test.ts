import { describe, expect, it, vi } from 'vitest';
import signed from './fixtures/delivered-signed.json' with { type: 'json' };
import photo from './fixtures/delivered-photo.json' with { type: 'json' };
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { parseBest } from '../best-express-vn/parser.js';
import { adapter, BEST_MY, BEST_MY_API, BestExpressMyTracker, bestMyPageUrl } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const SIGNED = signed.data.expressList[0]!.expressId;
const PHOTO = photo.data.expressList[0]!.expressId;
const RISK = { success: false, errorCode: 'risk_001' };
const capture = (data: unknown, extra: Record<string, unknown> = {}, number = PHOTO) => ({ url: BEST_MY_API, status: 200,
  trackingNumberSubmitted: number, headers: {}, body: JSON.stringify(data), ...extra });
function harness(rows: unknown[] = [capture(RISK), capture(photo)], reason = 'best-my-reply', number = PHOTO) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ url: bestMyPageUrl(number), html: '', statusCode: 200,
    tier: 3, cookies: [], capturedResponses: rows, timings: [{ tier: 3, reason }] }), { headers: { 'content-type': 'application/json' } }));
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, environment, tracker: new BestExpressMyTracker(environment) };
}

describe('BEST Express Malaysia tracker', () => {
  it('reads a signed delivery with its site, courier scan and signer, on Malaysia\'s clock', () => {
    const result = parseBest(signed, SIGNED, BEST_MY);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: 'See Tshiung Han',
      last_status_text: 'See Tshiung Han POD', timezone: 'Asia/Kuala_Lumpur' });
    expect(result.events).toHaveLength(2);
    expect(result.events?.[0]).toMatchObject({ location: 'KLOUG, Kuala Lumpur', provider_code: '17', stage: 'delivered' });
    expect(result.events?.[1]).toMatchObject({ description: 'delivery on the way', provider_code: '04', stage: 'out_for_delivery' });
    // The courier of the round, in fields of their own.
    expect(result.courier_name).toBeTruthy();
    expect(result.courier_phone).toMatch(/^0\d{9}$/);
    expect(JSON.stringify(result.events)).not.toMatch(/SB\.LUN|\d{9,}/);
  });

  it('names no signer for a photographed delivery', () => {
    const result = parseBest(photo, PHOTO, BEST_MY);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Photo sign POD' });
    expect(result.signed_by).toBeUndefined();
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'accepted']);
    expect(result.events?.at(-1)).toMatchObject({ description: 'Pickup', location: 'SGKJG04, Kajang' });
    expect(result.courier_name).toBeTruthy();
    expect(JSON.stringify(result.events)).not.toMatch(/Pandiyan|\d{9,}/);
  });

  it.each(statuses.entries)('maps $wording', entry => {
    expect(statusMap.stage(entry.code ?? '', normalizeStatusWording(entry.wording))).toBe(entry.stage);
  });

  it('asks the browser service for the page and its bound lookup, and reads the verified reply', async () => {
    const h = harness();
    await expect(h.tracker.fetch(PHOTO.toLowerCase())).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: bestMyPageUrl(PHOTO), skipHttp: true, maxTier: 3,
      captureResponses: [BEST_MY_API] });
    expect(adapter(h.environment)).toMatchObject({ id: 'best-express-my', steps: ['trawl'], recordsSteps: true });
    expect(adapter(h.environment).recognize).toBeUndefined();
    await expect(h.tracker.fetch(PHOTO, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'budget' });
    await expect(h.tracker.fetch('6085-')).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('keeps an unknown waybill, an unfinished verification and refusals apart', async () => {
    await expect(harness([capture(RISK), capture({ success: true, data: { expressList: [], notMatchCodeList: [] } })]).tracker.fetch(PHOTO))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(harness([capture(RISK)]).tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([], 'best-my-verification_unfinished').tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([], 'best-my-runtime').tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([capture(null, { status: 429, body: null, headers: { 'retry-after': '60' } })]).tracker.fetch(PHOTO))
      .rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60000 });
    await expect(harness([capture(null, { status: 403, body: null })]).tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(photo, {}, SIGNED)]).tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(signed)]).tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(photo, { truncated: true })]).tracker.fetch(PHOTO)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('needs the browser service', async () => {
    await expect(new BestExpressMyTracker({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null }).fetch(PHOTO))
      .rejects.toMatchObject({ kind: 'challenge' });
  });
});
