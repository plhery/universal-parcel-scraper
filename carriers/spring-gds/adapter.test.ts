import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { RateLimitedError, retryAfterMsOf } from '../../core/errors/index.js';
import { deliveryHandoff, noHistoryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import type { CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import type { Stage } from '../../core/status/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { scanTemplate } from '../../core/status/templates.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, fetchPostNL, mergePostNLTrackers, parsePostNLDomesticResponse, parsePostNLTrackingResponse, PostNLTracker } from './adapter.js';
import { postNLStatus, statusMap } from './status.js';

const folder = path.dirname(fileURLToPath(import.meta.url));
const carrier = JSON.parse(
  readFileSync(path.join(folder, 'carrier.json'), 'utf8'),
) as { capabilities: string[] };

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(folder, 'fixtures', name), 'utf8'));
}

const POSTNL_WRONG_NUMBER = 'LT000000000NL';

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PostNL transient failures', () => {
  beforeEach(() => vi.useFakeTimers());

  // The token call waits the 6 s PostNL asks for; the tracking call pauses 2 s, since another backend may have room.
  it.each([['authentication', 6_000], ['tracking', 2_000]] as const)('recovers from a rate-limited %s request', async (step, pause) => {
    const responses = [
      jsonResponse({ access_token: 'visitor-token' }),
      jsonResponse({ data: { items: [{ item: POSTNL_WRONG_NUMBER, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] } }),
    ];
    responses.splice(step === 'authentication' ? 0 : 1, 0, new Response('', {
      status: 429, headers: { 'Retry-After': '6' },
    }));
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => responses.shift()!);
    const result = fetchPostNL(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(pause - 1);
    expect(fetcher).toHaveBeenCalledTimes(step === 'authentication' ? 1 : 2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 'in_transit', events: [{ stage: 'accepted' }] });
    expect(fetcher).toHaveBeenCalledTimes(3);
    const trackingRequests = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/tracking-items'));
    for (const [, init] of trackingRequests) {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer visitor-token' });
      expect(JSON.parse(String(init?.body))).toEqual({ items: [POSTNL_WRONG_NUMBER], language_code: 'en' });
    }
  });

  const refusal = (wait: string) => new Response('', { status: 429, headers: { 'Retry-After': wait } });

  it('replays a refused tracking call just after the wait PostNL asks for when it is shorter than 2 s', async () => {
    const responses = [jsonResponse({ access_token: 'visitor-token' }), refusal('1'), refusal('2'),
      jsonResponse({ data: { items: [{ item: POSTNL_WRONG_NUMBER, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] } })];
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => responses.shift()!);
    const result = fetchPostNL(POSTNL_WRONG_NUMBER);
    // 1 s and 250 ms, then 2 s.
    await vi.advanceTimersByTimeAsync(1_249);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 'in_transit', events: [{ stage: 'accepted' }] });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  // Several backends keep the quota, each with its own minute: one asks for 46 s while the next has room.
  it('replays a tracking call refused with a long wait after 2 s', async () => {
    const responses = [jsonResponse({ access_token: 'visitor-token' }), refusal('46'), refusal('38'), refusal('52'),
      jsonResponse({ data: { items: [{ item: POSTNL_WRONG_NUMBER, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] } })];
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => responses.shift()!);
    const result = fetchPostNL(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(fetcher).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 'in_transit', events: [{ stage: 'accepted' }] });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  const tracked = () => jsonResponse({ data: { items: [{ item: POSTNL_WRONG_NUMBER, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] } });
  const trackingCalls = (fetcher: { mock: { calls: Parameters<typeof fetch>[] } }) => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/tracking-items')).length;

  it('keeps replaying a refused tracking call until a late try goes through', async () => {
    let refusals = 10;
    const fetcher = vi.fn<typeof fetch>(async (url) => !String(url).endsWith('/tracking-items') ? jsonResponse({ access_token: 'visitor-token' })
      : refusals-- > 0 ? refusal('46') : tracked());
    const result = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(trackingCalls(fetcher)).toBe(10);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 'in_transit' });
    expect(trackingCalls(fetcher)).toBe(11);
  });

  // A try every 2 s from 0 to 22 s, the last one at 23.5 s so it keeps 1.5 s for its answer within the 25 s lookup.
  it.each([
    [{ 'Retry-After': '46' }, 'asking to wait 46 s', 46_000],
    [{}, 'without saying how long to wait', undefined],
  ])('leaves the 429 standing at the deadline with the tries it made and the wait PostNL named (%j)', async (headers, wording, wait) => {
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith('/tracking-items')
      ? new Response('', { status: 429, headers }) : jsonResponse({ access_token: 'visitor-token' }));
    const result = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await result).toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs: wait,
      message: `PostNL tracking refused the request with HTTP 429 on each of 13 tries over 24 s, ${wording}` });
    expect(trackingCalls(fetcher)).toBe(13);
  });

  it('makes a try just after the earliest wait PostNL named when it fits before the deadline', async () => {
    const responses = [refusal('3'), refusal('40'), tracked()];
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith('/tracking-items') ? responses.shift()! : jsonResponse({ access_token: 'visitor-token' }));
    const result = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(trackingCalls(fetcher)).toBe(2);
    await vi.advanceTimersByTimeAsync(1_249);
    expect(trackingCalls(fetcher)).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 'in_transit' });
    expect(trackingCalls(fetcher)).toBe(3);
  });

  it('reads the wait from x-rate-limit-reset when a refusal has no Retry-After', async () => {
    const responses = [new Response('', { status: 429, headers: { 'x-rate-limit-reset': new Date(Date.now() + 1_000).toISOString() } }), tracked()];
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith('/tracking-items') ? responses.shift()! : jsonResponse({ access_token: 'visitor-token' }));
    const result = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(1_249);
    expect(trackingCalls(fetcher)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 'in_transit' });
  });

  it('skips the try after a wait that ends too close to the deadline', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith('/tracking-items') ? refusal('3') : jsonResponse({ access_token: 'visitor-token' }));
    const result = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { budgetMs: 4_000 }).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await result).toMatchObject({ kind: 'rate_limited', retryAfterMs: 3_000,
      message: 'PostNL tracking refused the request with HTTP 429 on each of 2 tries over 2 s, asking to wait 3 s' });
    expect(trackingCalls(fetcher)).toBe(2);
  });

  it('leaves the refusal standing when a replay does not answer before the deadline', async () => {
    const clock = fakeBudgetClock();
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (!String(url).endsWith('/tracking-items')) return jsonResponse({ access_token: 'visitor-token' });
      if (trackingCalls(fetcher) === 1) return refusal('46');
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }));
    });
    const result = await clock.settle(new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { budgetMs: 5_000 }).catch((caught: unknown) => caught));
    expect(result).toMatchObject({ kind: 'rate_limited', retryAfterMs: 46_000,
      message: 'PostNL tracking refused the request with HTTP 429 on each of 2 tries over 5 s, asking to wait 46 s' });
  });

  it('reports a cancellation during a pause as a cancellation, not a rate limit', async () => {
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith('/tracking-items') ? refusal('6') : jsonResponse({ access_token: 'visitor-token' }));
    const result = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { signal: abort.signal }).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(500);
    abort.abort();
    const error = await result;
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(error).not.toBeInstanceOf(RateLimitedError);
    expect(trackingCalls(fetcher)).toBe(1);
  });

  // The quota is the same for every visitor, so a call refused on every try rests the lookups that follow it.
  it('sends nothing until the soonest wait PostNL gave a call it refused on five tries or more', async () => {
    const responses = [jsonResponse({ access_token: 'visitor-token' }), ...['46', '38', '52', '25', '31'].map(refusal),
      jsonResponse({ access_token: 'visitor-token' }), tracked()];
    const fetcher = vi.fn<typeof fetch>(async () => responses.shift()!);
    const tracker = new PostNLTracker({ fetcher });
    // Tries at 0, 2, 4, 6 and 8 s; a sixth would not fit before the 10 s deadline.
    const refused = tracker.fetch(POSTNL_WRONG_NUMBER, { budgetMs: 10_000 }).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await refused).toMatchObject({ kind: 'rate_limited', status: 429 });
    expect(fetcher).toHaveBeenCalledTimes(6);
    await expect(tracker.fetch(POSTNL_WRONG_NUMBER, { budgetMs: 10_000 }))
      .rejects.toMatchObject({ kind: 'rate_limited', reason: 'self_paced', retryAfterMs: 23_000 });
    expect(fetcher).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(5_000);
    const waited = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(17_999);
    expect(fetcher).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waited).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(8);
  });

  it('lets one lookup at a time ask PostNL through a transport', async () => {
    const responses = [jsonResponse({ access_token: 'visitor-token' }), refusal('2'), tracked(),
      jsonResponse({ access_token: 'visitor-token' }), tracked()];
    const fetcher = vi.fn<typeof fetch>(async () => responses.shift()!);
    const first = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    const second = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(first).resolves.toMatchObject({ status: 'in_transit' });
    await expect(second).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('fails as its own pacing, sending nothing, when a lookup cannot wait for its turn', async () => {
    const responses = [jsonResponse({ access_token: 'visitor-token' }), refusal('2'), tracked()];
    const fetcher = vi.fn<typeof fetch>(async () => responses.shift()!);
    const first = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER);
    const second = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { budgetMs: 4_000 }).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await second).toMatchObject({ kind: 'rate_limited', reason: 'self_paced' });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe('PostNL wrong-number handling', () => {
  it('maps the explicit barcode-not-found item to a privacy-safe 404', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({
        status: 'success',
        data: {
          items: [{
            item: POSTNL_WRONG_NUMBER,
            message: 'The shipment barcode was not found. Private upstream details',
            events: [],
          }],
        },
      }));

    try {
      await fetchPostNL(POSTNL_WRONG_NUMBER);
      throw new Error('Expected the lookup to fail');
    } catch (error) {
      expect(error).toMatchObject({ name: 'NotFoundError', status: 404, kind: 'not_found' });
      expect(String(error)).toContain('PostNL could not locate the shipment');
      expect(String(error)).not.toContain('Private upstream details');
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [, init] = fetcher.mock.calls[1]!;
    expect(JSON.parse(String(init?.body))).toEqual({
      items: [POSTNL_WRONG_NUMBER],
      language_code: 'en',
    });
  });

  it('rejects an answer describing a different shipment', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({
        data: { items: [{ item: 'LT111111111NL', events: [] }] },
      }));

    await expect(fetchPostNL(POSTNL_WRONG_NUMBER)).rejects.toThrow('different or ambiguous shipment');
  });

  it('refuses a visitor token that is missing or implausibly long', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ access_token: '' }))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'x'.repeat(16_385) }));

    await expect(fetchPostNL(POSTNL_WRONG_NUMBER)).rejects.toThrow('invalid visitor token');
    await expect(fetchPostNL(POSTNL_WRONG_NUMBER)).rejects.toThrow('invalid visitor token');
  });

  it('uses the environment fetcher the factory hands the tracker', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({
        data: { items: [{ item: POSTNL_WRONG_NUMBER, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] },
      }));
    const global = vi.spyOn(globalThis, 'fetch');

    await expect(new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER))
      .resolves.toMatchObject({ status: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(global).not.toHaveBeenCalled();
  });
});

describe('PostNL recognition', () => {
  const SERIES = '181011999999999980';

  it('asks the international tracker about the recognized series only', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({
        data: { items: [{ item: SERIES, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] },
      }))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({
        data: { items: [{ item: SERIES, message: 'The shipment barcode was not found.', events: [] }] },
      }));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });

    for (const number of [POSTNL_WRONG_NUMBER, '3SABCD000000017', '182011000000000017']) {
      await expect(instance.recognize!(number), number).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(instance.recognize!(SERIES)).resolves.toEqual({ known: true, lastActivityAt: '2026-08-30T10:00:00.000Z' });
    await expect(instance.recognize!(SERIES)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('settles nothing about a barcode for Spain it does not list, whatever its digits say of Sending', async () => {
    const spain = '7899999999999999999917';
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({ data: { items: [{ item: spain, message: 'The shipment barcode was not found.', events: [] }] } }));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(spain)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'tracker_not_listed' });
  });
});

describe('PostNL visitor token', () => {
  const tracked = () => jsonResponse({
    data: { items: [{ item: POSTNL_WRONG_NUMBER, events: [{ category: 'Processing', datetime_local: '2026-08-30T12:00:00Z', country_code: 'NL' }] }] },
  });
  const tokenCalls = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/auth/token')).length;
  const bearers = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => fetcher.mock.calls
    .filter(([url]) => String(url).endsWith('/tracking-items'))
    .map(([, init]) => (init?.headers as Record<string, string>).Authorization);

  it('is minted once for a tracker\'s lookups and again shortly before it expires', async () => {
    let now = Date.parse('2026-10-20T08:00:00Z');
    let minted = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith('/auth/token')
      ? jsonResponse({ access_token: `visitor-token-${++minted}`, expires_in: 86_400, token_type: 'Bearer' }) : tracked());
    const tracker = new PostNLTracker({ fetcher, now: () => new Date(now) });

    await tracker.fetch(POSTNL_WRONG_NUMBER);
    now += 23 * 3_600_000;
    await tracker.fetch(POSTNL_WRONG_NUMBER);
    expect(tokenCalls(fetcher)).toBe(1);
    now += 3_600_000 - 4 * 60_000;
    await tracker.fetch(POSTNL_WRONG_NUMBER);
    expect(tokenCalls(fetcher)).toBe(2);
    expect(bearers(fetcher)).toEqual(['Bearer visitor-token-1', 'Bearer visitor-token-1', 'Bearer visitor-token-2']);
  });

  it('serves one lookup when the reply gives no lifetime', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => String(url).endsWith('/auth/token')
      ? jsonResponse({ access_token: 'visitor-token' }) : tracked());
    const tracker = new PostNLTracker({ fetcher });

    await tracker.fetch(POSTNL_WRONG_NUMBER);
    await tracker.fetch(POSTNL_WRONG_NUMBER);
    expect(tokenCalls(fetcher)).toBe(2);
  });

  it('is replaced once when PostNL refuses the shared one, and dropped when it refuses a new one', async () => {
    let minted = 0;
    const refused = new Set<string>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (String(url).endsWith('/auth/token')) return jsonResponse({ access_token: `visitor-token-${++minted}`, expires_in: 86_400 });
      return refused.has((init?.headers as Record<string, string>).Authorization ?? '') ? new Response('', { status: 401 }) : tracked();
    });
    const tracker = new PostNLTracker({ fetcher });

    await expect(tracker.fetch(POSTNL_WRONG_NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    refused.add('Bearer visitor-token-1');
    await expect(tracker.fetch(POSTNL_WRONG_NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    expect(bearers(fetcher)).toEqual(['Bearer visitor-token-1', 'Bearer visitor-token-1', 'Bearer visitor-token-2']);
    refused.add('Bearer visitor-token-2').add('Bearer visitor-token-3');
    // The shared token is replaced once; the new one is refused too and the lookup fails.
    await expect(tracker.fetch(POSTNL_WRONG_NUMBER)).rejects.toMatchObject({ status: 401 });
    await expect(tracker.fetch(POSTNL_WRONG_NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    expect(bearers(fetcher).slice(3)).toEqual(['Bearer visitor-token-2', 'Bearer visitor-token-3', 'Bearer visitor-token-4']);
    expect(tokenCalls(fetcher)).toBe(4);
  });
});

describe('official PostNL status categories', () => {
  it.each([
    ['Pre-advised', 'pending', 'registered'],
    ['Preparing', 'pending', 'registered'],
    ['Processing', 'in_transit', 'accepted'],
    ['Departed', 'in_transit', 'in_transit'],
    ['Arrived', 'in_transit', 'in_transit'],
    ['In transit', 'in_transit', 'in_transit'],
    ['Transit', 'in_transit', 'in_transit'],
    ['Customs', 'in_transit', 'customs'],
    ['Out for delivery', 'out_for_delivery', 'out_for_delivery'],
    ['Pick-up point', 'out_for_delivery', 'ready_for_pickup'],
    ['Delivered', 'delivered', 'delivered'],
    // PostNL's own spelling, kept next to the corrected one.
    ['Unsuccesfull', 'exception', 'failed_attempt'],
    ['Unsuccessful', 'exception', 'failed_attempt'],
    ['Undelivered', 'exception', 'failed_attempt'],
    ['Returned', 'exception', 'returned'],
    ['Exception', 'exception', 'exception'],
  ] as const)('maps %s to %s / %s', async (category, status, stage) => {
    expect(postNLStatus(category)).toEqual({ status, stage });
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ access_token: 'visitor-token' }))
      .mockResolvedValueOnce(jsonResponse({
        data: {
          items: [{
            item: POSTNL_WRONG_NUMBER,
            events: [{
              category,
              datetime_local: '2026-08-30T12:00:00Z',
              status_description: `${category} event`,
            }],
          }],
        },
      }));

    await expect(fetchPostNL(POSTNL_WRONG_NUMBER)).resolves.toMatchObject({
      status,
      current_stage: stage,
      events: [{ stage }],
    });
  });

  it('leaves an unfamiliar category and the shipment status unknown', () => {
    expect(postNLStatus('Handed to partner')).toBeUndefined();
    // Under an unsuccessful delivery's category, though no round took the item out.
    expect(postNLStatus('Unsuccesfull', 'Arrived at PostNL – Item not allowed (X-ray) and rejected', '8005')).toEqual({ status: 'exception', stage: 'exception' });
    const result = parsePostNLTrackingResponse({
      data: {
        items: [{
          item: POSTNL_WRONG_NUMBER,
          events: [{ category: 'Handed to partner', datetime_local: '2026-08-30T12:00:00Z' }],
        }],
      },
    }, POSTNL_WRONG_NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.current_stage).toBeUndefined();
    expect(result.events?.[0]?.stage).toBeUndefined();
  });
});

describe('PostNL declared capabilities and privacy', () => {
  const delivered = parsePostNLTrackingResponse(fixture('delivered.json'), 'LX999999987NL');
  // The domestic tracker's slot, from a synthetic reply.
  const slotted = parsePostNLDomesticResponse({ colli: { '3SABCD123456789': {
    barcode: '3SABCD123456789', isDelivered: false, statusPhase: { index: 3, message: 'Driver is en route' },
    observations: [{ observationDate: '2026-05-12T08:38:33+02:00', observationCode: 'J05', description: 'Driver is en route' }],
    eta: { type: 'Specific', start: '2026-05-12T14:30:00+02:00', end: '2026-05-12T16:30:00+02:00' },
    recipient: { names: { personName: 'Synthetic Person' }, address: { street: 'Synthetic Street', houseNumber: '12', town: 'SYNTHETIC TOWN' } },
    sender: { names: { companyName: 'Synthetic Shop' } }, details: { dimensions: { height: 50, width: 210, depth: 265, weight: 260 } },
  } } }, '3SABCD123456789');
  const waiting = parsePostNLDomesticResponse({ colli: { '3SABCD123456789': {
    barcode: '3SABCD123456789', isDelivered: false,
    observations: [{ observationDate: '2026-05-12T14:47:00+02:00', observationCode: 'J12', description: 'Shipment to be collected at PostNL outlet' }],
    retailDeliveryLocation: { locationName: 'Example Shop', address: { street: 'Voorbeeldstraat', houseNumber: '7', postalCode: '1234ZZ', town: 'VOORBEELDSTAD' } },
  } } }, '3SABCD123456789');
  const checks: Record<string, (result: CarrierResult) => boolean> = {
    history: (result) => (result.events?.length ?? 0) > 0,
    location: (result) => (result.events ?? []).some((event) => Boolean(event.location)),
    eta: (result) => Boolean(result.expected_delivery),
    eta_window: (result) => Boolean(result.expected_delivery_from),
    pickup_point: (result) => Boolean(result.pickup_point),
    weight: (result) => result.weight_kg != null,
    dimensions: (result) => Boolean(result.dimensions_text),
    delivered_at: (result) => Boolean(result.delivered_at),
    provider_code: (result) => (result.events ?? []).some((event) => Boolean(event.provider_code)),
    receiver_name: (result) => Boolean(result.receiver_name),
    receiver_address: (result) => Boolean(result.receiver_address),
    sender_name: (result) => Boolean(result.sender_name),
  };

  it.each([
    ['CH', 'CH'], [' fi ', 'FI'], ['Switzerland', undefined], [123, undefined], [null, undefined],
  ])('projects only a structured destination code: %s', (destination_code, expected) => {
    const result = parsePostNLTrackingResponse({ data: { items: [{
      item: 'LX999999987NL', destination_code,
      events: [{ category: 'Processing', country_code: 'NL' }],
    }] } }, 'LX999999987NL');
    expect(result.destination_country).toBe(expected);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.status).toBe('in_transit');
  });

  it('never treats a transit scan country as the shipment destination', () => {
    const result = parsePostNLTrackingResponse({ data: { items: [{ item: 'LX999999987NL',
      events: [{ category: 'Arrived', country_code: 'CH', country_name: 'Switzerland' }],
    }] } }, 'LX999999987NL');
    expect(result.destination_country).toBeUndefined();
  });

  it('keeps the journey and the country of each scan', () => {
    expect(delivered).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Shipment delivered',
      last_update: '2026-09-03T10:12:00+02:00',
      // PostNL's international tracker publishes no estimate.
      expected_delivery: null,
      delivered_at: '2026-09-03T10:12:00+02:00',
    });
    // Each scan keeps its category with its status number, which the parcel app's review reads.
    expect(delivered.events?.map((event) => [event.stage, event.location, event.provider_code])).toEqual([
      ['delivered', 'Netherlands', '37/delivered'],
      ['out_for_delivery', 'Netherlands', '74/out for delivery'],
      ['customs', 'Netherlands', '6060/customs'],
      ['registered', 'CN', '1233/pre-advised'],
    ]);
  });

  it('reads each scan in its own country\'s zone, not as the UTC PostNL labels it', () => {
    expect(delivered.events?.map((event) => event.time)).toEqual([
      '2026-09-03T10:12:00+02:00', '2026-09-03T06:40:00+02:00', '2026-09-01T19:05:00+02:00', '2026-08-28T11:00:00+08:00',
    ]);
    const multiZone = parsePostNLTrackingResponse({ data: { items: [{ item: 'LX999999987NL',
      events: [{ category: 'Processing', datetime_local: '2026-09-02T08:00:00Z', country_code: 'US' }],
    }] } }, 'LX999999987NL');
    // A country with several zones cannot be resolved; the provider's text is kept.
    expect(multiZone.events?.[0]).toMatchObject({ local_time: '2026-09-02T08:00:00' });
    expect(multiZone.events?.[0]).not.toHaveProperty('time');
    expect(multiZone.last_update).toBeNull();
  });

  it.each(carrier.capabilities)('declares %s and a fixture proves it', (capability) => {
    const check = checks[capability];
    expect(check, `unknown capability ${capability}`).toBeTypeOf('function');
    expect([delivered, slotted, waiting].some((result) => check!(result))).toBe(true);
  });

  it('drops the link to the signature', () => {
    expect(JSON.stringify(delivered)).not.toContain('proof-of-delivery');
  });
});

describe('PostNL ambiguity and clock safety', () => {
  const number = 'LX999999987NL';
  const payload = (events: Record<string, unknown>[]) => ({ data: { items: [{ item: number, events }] } });

  it.each([
    ['Processing', 'The item is out for delivery', 'out_for_delivery'],
    ['Processing', 'The item is at the local sorting centre', 'in_transit'],
    ['Processing', 'The item has arrived at the domestic sorting centre', 'in_transit'],
    ['Processing', 'The item is on transport to the local sorting centre', 'in_transit'],
    ['Processing', 'The item is at the local delivery office', 'in_transit'],
    ['Transit', 'Consignment received at the PostNL Acceptance Centre', 'accepted'],
    // An item scan that can follow the acceptance centre by days.
    ['Transit', 'The item is received by PostNL', 'in_transit'],
    ['Transit', 'The shipment is handed over in bulk final acceptance of the item to be confirmed', 'accepted'],
    ['Transit', 'The item is on transport to the country of destination', 'in_transit'],
    ['Arrived', 'Consignment received at the PostNL Acceptance Centre', 'in_transit'],
    ['Processing', 'Driver is en route to the pickup location', 'in_transit'],
    ['Undelivered', 'Undeliverable item, has been returned to shipper', 'returned'],
    ['Undelivered', 'The item has been returned and arrived at PostNL', 'exception'],
    ['Undelivered', 'The item is unclaimed and will be returned to sender', 'exception'],
    ['Undelivered', 'The item cannot be delivered and will be returned', 'failed_attempt'],
    ['Customs', 'The item is released by customs', 'in_transit'],
    ['Customs', 'The item is not released by customs', 'customs'],
    ['Customs', 'The item will be released by customs', 'customs'],
    ['Processing', 'The item will be out for delivery', 'accepted'],
    ['Processing', 'Not out for delivery', 'accepted'],
    ['Future category', 'The item is out for delivery', undefined],
  ])('refines only the observed category and exact label: %s / %s', (category, description, stage) => {
    const result = parsePostNLTrackingResponse(payload([{ category, status_description: description }]), number);
    expect(result.events?.[0]?.stage).toBe(stage);
    expect(result.current_stage).toBe(stage);
  });

  it('leaves a parcel released from customs in the second it entered it in transit', () => {
    const scan = (status: number, category: string, status_description: string, datetime_local = '2026-12-08T10:20:00Z') => (
      { status, category, status_description, datetime_local, country_code: 'KZ', country_name: 'KAZAKHSTAN' });
    const result = parsePostNLTrackingResponse(payload([
      scan(31, 'Customs', 'The item is at customs'), scan(30, 'Arrived', 'The item has been processed in the country of destination'),
      scan(38, 'Customs', 'The item is released by customs'), scan(134, 'Arrived', 'The item has arrived in the country of destination', '2026-12-07T13:40:00Z'),
    ]), number);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'The item is released by customs' });
    expect(result.events?.map((event) => event.provider_code)).toEqual(['38/customs', '31/customs', '30/arrived', '134/arrived']);
    // A release before the parcel is held again stays where it is.
    expect(parsePostNLTrackingResponse(payload([scan(31, 'Customs', 'The item is at customs', '2026-12-08T10:21:00Z'),
      scan(38, 'Customs', 'The item is released by customs')]), number).current_stage).toBe('customs');
  });

  it("dates La Poste's scans in Réunion on Paris's clock, and shows them at the island's hour", () => {
    const scan = (status: number, category: string, status_description: string, datetime_local: string) => (
      { status, category, status_description, datetime_local, country_code: 'RE', country_name: 'REUNION' });
    const result = parsePostNLTrackingResponse(payload([
      scan(37, 'Delivered', 'The item has been delivered successfully', '2026-12-08T08:50:00Z'),
      scan(30, 'Arrived', 'The item has been processed in the country of destination', '2026-12-07T05:15:00Z'),
      scan(135, 'Arrived', 'The consignment has arrived in the country of destination', '2026-11-19T14:30:00Z'),
    ]), number);
    expect(result.events?.map((event) => event.time)).toEqual(['2026-12-08T11:50:00+04:00', '2026-12-07T08:15:00+04:00', '2026-11-19T14:30:00+04:00']);
    expect(result.delivered_at).toBe('2026-12-08T11:50:00+04:00');
  });

  it.each([
    [37, '37/processing'], ['3054', '3054/processing'], [' 74 ', '74/processing'], [-1, undefined], [1.5, undefined], ['B24', undefined], [null, undefined],
  ])('keeps only a numeric scan code as the provider code: %j', (status, expected) => {
    const result = parsePostNLTrackingResponse(payload([{ category: 'Processing', status }]), number);
    expect(result.events?.[0]?.provider_code).toBe(expected);
  });

  it('keeps a scan without a category under its status number alone', () => {
    const result = parsePostNLTrackingResponse(payload([{ category: ' ', status: 37, status_description: 'Synthetic scan' }]), number);
    expect(result.events?.[0]).toMatchObject({ provider_code: '37', description: 'Synthetic scan' });
  });

  it('reads incorrect as not found only for a 3S layout the endpoint reads, and asks the postcode a 3S barcode or a PostNL item it lacks', () => {
    const response = (item: string, message: string) => ({ status: 'success', data: { items: [{ item, message, events: [] as unknown[] }] } });
    const fifteen = '3SABCD123456789';
    expect(() => parsePostNLTrackingResponse(response(fifteen, 'The shipment barcode was incorrect.'), fifteen)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePostNLTrackingResponse(response(fifteen, 'Synthetic note'), fifteen)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // Parcel EU barcodes are thirteen characters, and the endpoint calls all of them incorrect, as it does fourteen-character
    // ones: it says nothing about them, not even that PostNL lists them, and the domestic tracker can show them.
    for (const unreadable of ['3SABCD1234567', '3SABCD12345678', '3SABC12345678', '3SABC1234567890']) {
      expect(() => parsePostNLTrackingResponse(response(unreadable, 'The shipment barcode was incorrect.'), unreadable), unreadable)
        .toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
    }
    // A layout the domestic tracker does not take either stays inconclusive, and is not told as listed.
    for (const unreadable of ['3SABC123456789', 'CB999999980GB']) {
      expect(() => parsePostNLTrackingResponse(response(unreadable, 'The shipment barcode was incorrect.'), unreadable), unreadable)
        .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'tracker_not_listed' }));
    }
    // A 3S barcode sent within the Netherlands is on the domestic tracker only.
    for (const domestic of [fifteen, '3SABCD12345678', '3SABCD1234567']) {
      expect(() => parsePostNLTrackingResponse(response(domestic, 'The shipment barcode was not found.'), domestic))
        .toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
    }
    expect(() => parsePostNLTrackingResponse(response('3SABC123456789', 'The shipment barcode was not found.'), '3SABC123456789'))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    // So is an item posted at PostNL's counters for abroad, under PostNL's own S10 number; another post's stays not found,
    // as does a number whose check digit fails.
    expect(() => parsePostNLTrackingResponse(response('CW999999995NL', 'The shipment barcode was not found.'), 'CW999999995NL'))
      .toThrow(expect.objectContaining({ kind: 'input_required', field: 'postcode' }));
    for (const other of ['RR999999995GB', 'CW999999990NL']) {
      expect(() => parsePostNLTrackingResponse(response(other, 'The shipment barcode was not found.'), other), other)
        .toThrow(expect.objectContaining({ kind: 'not_found' }));
    }
  });

  it("keeps PostNL's not found inconclusive for Spring's barcodes for Spain, which its tracker lists only through PostNL's network", () => {
    const response = (item: string) => ({ status: 'success', data: { items: [{ item, message: 'The shipment barcode was not found.', events: [] }] } });
    const spain = '7899999999999999999917';
    let missed: unknown;
    try { parsePostNLTrackingResponse(response(spain), spain); } catch (caught) { missed = caught; }
    expect(missed).toMatchObject({ kind: 'indeterminate', reason: 'tracker_not_listed' });
    // Sending holds the parcel under the barcode's first twelve digits.
    expect(noHistoryHandoff('spring-gds', spain, missed)).toEqual({ carrier: 'sending', number: '789999999999', basis: 'partner' });
    // Another twenty-two digits stay not found.
    expect(() => parsePostNLTrackingResponse(response('7799999999999999999917'), '7799999999999999999917'))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it("names Sending and its number for a barcode for Spain that PostNL's tracker shows or lists", () => {
    const spain = '7899999999999999999917';
    const answer = (events: object[]) => ({ data: { items: [{ item: spain, destination_code: 'ES', events }] } });
    const result = parsePostNLTrackingResponse(answer([{ category: 'Processing', country_code: 'ES' }]), spain);
    expect(result).toMatchObject({ status: 'in_transit', delivery_carrier: 'sending', delivery_tracking_number: '789999999999' });
    expect(deliveryHandoff('spring-gds', spain, result)).toEqual({ carrier: 'sending', number: '789999999999', basis: 'partner' });
    expect(() => parsePostNLTrackingResponse(answer([]), spain))
      .toThrow(expect.objectContaining({ reason: 'listed', deliveryCarrier: 'sending', deliveryTrackingNumber: '789999999999' }));
  });

  it('hands a listed Sending number from 78 to Sending, and keeps other listed items without a partner', () => {
    const listed = (item: string) => ({ data: { items: [{ item, events: [] }] } });
    let error: unknown;
    try { parsePostNLTrackingResponse(listed('789999999990'), '789999999990'); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'sending' });
    expect(noHistoryHandoff('spring-gds', '789999999990', error)).toEqual({ carrier: 'sending', number: '789999999990', basis: 'partner' });
    for (const other of ['779999999990', '7899999999901', '78999999999', number]) {
      let unpartnered: unknown;
      try { parsePostNLTrackingResponse(listed(other), other); } catch (caught) { unpartnered = caught; }
      expect(unpartnered, other).toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
      expect((unpartnered as { deliveryCarrier?: string }).deliveryCarrier, other).toBeUndefined();
    }
  });

  it('refuses duplicate matching identities and an echo with empty history', () => {
    const value = payload([{ category: 'Processing' }]);
    value.data.items.push(value.data.items[0]!);
    expect(() => parsePostNLTrackingResponse(value, number)).toThrow('ambiguous shipment');
    expect(() => parsePostNLTrackingResponse(payload([]), number)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' }));
    const unrelated = payload([{ category: 'Processing' }]);
    unrelated.data.items.unshift({ item: 'LX000000005NL', events: [{ category: 'Delivered' }] });
    expect(parsePostNLTrackingResponse(unrelated, number).status).toBe('in_transit');
  });

  it.each([
    ['US', '2026-09-02T08:00:00Z', '2026-09-02T08:00:00'],
    ['ES', '2026-09-02T08:00:00Z', '2026-09-02T08:00:00'],
    ['PT', '2026-09-02T08:00:00Z', '2026-09-02T08:00:00'],
    ['NL', '2026-03-29T02:30:00Z', '2026-03-29T02:30:00'],
    ['NL', '2026-10-25T02:30:00Z', '2026-10-25T02:30:00'],
  ])('retains unresolved local digits for %s / %s without a delivery instant', (country_code, datetime_local, local_time) => {
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Delivered', country_code, datetime_local },
      { category: 'Delivered', country_code: 'NL', datetime_local: '2026-09-01T10:00:00Z' },
    ]), number);
    expect(result.events?.[0]).toMatchObject({ local_time, stage: 'delivered' });
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(result.events?.[1]?.time).toBe('2026-09-01T10:00:00+02:00');
    expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBe(local_time);
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads PostNL\'s own records on Amsterdam time and precise customs stamps as UTC', () => {
    // Newest first, as PostNL lists them: only these readings keep that order.
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Transit', country_code: 'NL', datetime_local: '2026-03-11T19:29:53.2942876Z', status_description: 'Item is nested to commercial bag' },
      { category: 'Transit', country_code: 'NL', datetime_local: '2026-03-11T19:49:00Z', status_description: 'Consignment received at the PostNL Acceptance Centre' },
      { category: 'Transit', country_code: 'NL', datetime_local: '2026-03-05T11:14:24.1629877Z', status_description: 'Pre-declaration of the item has been received by customs' },
      { category: 'Preparing', country_code: null, datetime_local: '2026-03-05T12:01:00Z', status_description: 'The item is ready for shipment' },
      { category: 'Pre-advised', country_code: null, datetime_local: '2026-03-05T10:01:00Z', status_description: 'The item is pre-advised to PostNL' },
    ]), number);
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-03-11T19:29:53.294Z', '2026-03-11T19:49:00+01:00', '2026-03-05T11:14:24.162Z',
      '2026-03-05T12:01:00+01:00', '2026-03-05T10:01:00+01:00',
    ]);
    // The customs pre-declaration before PostNL's acceptance is the item's data, not a movement.
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered', 'registered', 'registered']);
    // Summer time, with nothing dated around it.
    const summer = parsePostNLTrackingResponse(payload([
      { category: 'Pre-advised', country_code: '', country_name: null, datetime_local: '2026-09-14T15:20:00Z' },
    ]), number);
    expect(summer).toMatchObject({ last_update: '2026-09-14T15:20:00+02:00', current_stage: 'registered' });
  });

  it('reads the pre-declaration\'s receipt and the duties\' confirmation on Amsterdam time since August 2026', () => {
    // Two public items: in July the confirmation came five minutes after the clearance, in August two hours and five.
    const customs = (rows: [string, number, string][]) => parsePostNLTrackingResponse(payload(rows.map(([datetime_local, status, status_description]) =>
      ({ category: 'Transit', country_code: 'NL', status, datetime_local, status_description }))), number).events?.map((event) => event.time);
    expect(customs([
      ['2026-07-21T13:49:25.9962531Z', 6061, 'Duties and Taxes confirmed by customs'],
      ['2026-07-21T13:44:33.9043161Z', 6060, 'Item is cleared by customs'],
      ['2026-07-19T17:09:50.698231Z', 6010, 'Pre-declaration of the item has been received by customs'],
    ])).toEqual(['2026-07-21T13:49:25.996Z', '2026-07-21T13:44:33.904Z', '2026-07-19T17:09:50.698Z']);
    expect(customs([
      ['2026-08-05T20:46:56.021551Z', 6061, 'Duties and Taxes confirmed by customs'],
      ['2026-08-05T18:42:03.8244883Z', 6060, 'Item is cleared by customs'],
      ['2026-08-02T01:36:15.3964228Z', 6010, 'Pre-declaration of the item has been received by customs'],
    ])).toEqual(['2026-08-05T20:46:56.021+02:00', '2026-08-05T18:42:03.824Z', '2026-08-02T01:36:15.396Z']);
    // In winter the pre-declaration's receipt, thirteen minutes after the item is ready, is an hour ahead too.
    expect(customs([
      ['2026-12-02T15:20:10.1234567Z', 3178, 'Item is nested to commercial bag'],
      ['2026-12-02T10:31:12.7654321Z', 6061, 'Duties and Taxes confirmed by customs'],
      ['2026-12-02T09:31:02.1234567Z', 6060, 'Item is cleared by customs'],
      ['2026-11-24T14:20:30.7654321Z', 6010, 'Pre-declaration of the item has been received by customs'],
    ])).toEqual(['2026-12-02T15:20:10.123Z', '2026-12-02T10:31:12.765+01:00', '2026-12-02T09:31:02.123Z', '2026-11-24T14:20:30.765+01:00']);
  });

  it('reads the label\'s creation and the processing record without a country as UTC', () => {
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Transit', country_code: 'NL', status: 101, datetime_local: '2026-03-12T16:12:00Z', status_description: 'The item is processed at the PostNL sorting center' },
      { category: 'Transit', country_code: null, status: 3033, datetime_local: '2026-03-12T09:58:00Z', status_description: 'The item is being processed' },
      { category: 'Transit', country_code: 'NL', status: 173, datetime_local: '2026-03-12T10:53:00Z', status_description: 'Consignment received at the PostNL Acceptance Centre' },
      { category: 'Pre-advised', country_code: null, status: 1233, datetime_local: '2026-03-06T02:31:00Z', status_description: 'The item is pre-advised to PostNL' },
      { category: 'Pre-advised', country_code: null, status: 2001, datetime_local: '2026-03-01T18:13:00Z', status_description: 'The shipping label has been created' },
    ]), number);
    // On Amsterdam time the processing record would come before the acceptance listed under it.
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-03-12T16:12:00+01:00', '2026-03-12T09:58:00Z', '2026-03-12T10:53:00+01:00',
      '2026-03-06T02:31:00+01:00', '2026-03-01T18:13:00Z',
    ]);
  });

  it('reads PostNL\'s acceptance of an item flown in and collected at the airport as transit', () => {
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Transit', country_code: 'NL', status: 173, datetime_local: '2026-12-01T14:32:00Z', status_description: 'Consignment received at the PostNL Acceptance Centre' },
      { category: 'Transit', country_code: 'NL', status: 2122, datetime_local: '2026-11-29T16:15:00Z', status_description: 'The handling agent collected the shipment at the airport' },
      { category: 'Preparing', country_code: null, status: 1239, datetime_local: '2026-11-27T22:37:00Z', status_description: 'The item is ready for shipment' },
      { category: 'Preparing', country_code: null, status: 3179, datetime_local: '2026-11-25T17:16:43.313Z', status_description: 'Item is being processed' },
      { category: 'Pre-advised', country_code: null, status: 1233, datetime_local: '2026-11-22T20:45:00Z', status_description: 'The item is pre-advised to PostNL' },
    ]), number, new Date('2026-12-01T16:00:00Z'));
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'registered']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('reads pre-advice and Preparing statuses after the hub processed the item as transit, and those before it as registered', () => {
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Pre-advised', country_code: null, status: 1233, datetime_local: '2026-11-28T09:30:00Z', status_description: 'The item is pre-advised to PostNL' },
      { category: 'Preparing', country_code: null, status: 1239, datetime_local: '2026-11-28T09:10:00Z', status_description: 'The item is ready for shipment' },
      { category: 'Preparing', country_code: null, status: 2024, datetime_local: '2026-11-28T08:40:00Z', status_description: 'The item is ready for transport to the last mile carrier' },
      { category: 'Preparing', country_code: null, status: 3179, datetime_local: '2026-11-27T18:05:00Z', status_description: 'Item is being processed' },
      { category: 'Preparing', country_code: null, status: 1239, datetime_local: '2026-11-26T20:00:00Z', status_description: 'The item is ready for shipment' },
      { category: 'Pre-advised', country_code: null, status: 1233, datetime_local: '2026-11-26T12:00:00Z', status_description: 'The item is pre-advised to PostNL' },
    ]), number, new Date('2026-11-28T12:00:00Z'));
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'registered', 'registered']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it.each([
    ['one of its dated neighbours', '2026-03-05T12:30:00Z', new Date('2026-03-12T00:00:00Z')],
    ['the lookup, beyond an hour of clock skew', '2026-03-05T12:01:00Z', new Date('2026-03-05T09:59:00Z')],
  ])('keeps a record local when its Amsterdam reading contradicts %s', (_label, datetime_local, readAt) => {
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Transit', country_code: 'NL', datetime_local: '2026-03-05T11:14:24.1629877Z' },
      { category: 'Preparing', country_code: null, datetime_local },
    ]), number, readAt);
    expect(result.events?.[1]).toMatchObject({ local_time: datetime_local.slice(0, 19) });
    expect(result.events?.[1]).not.toHaveProperty('time');
  });

  it('keeps malformed current clock text separate from older dated scans', () => {
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Delivered', country_code: 'NL', datetime_local: '2026-02-30T12:00:00Z' },
      { category: 'Processing', country_code: 'NL', datetime_local: '2026-02-28T12:00:00Z' },
    ]), number);
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '2026-02-30T12:00:00Z' });
    expect(result.last_update).toBeNull();
    expect(result.delivered_at).toBeUndefined();
  });

  it.each(['+02:00', '-05:00', '+0130'])('preserves an unexpected nonzero offset %s without reinterpreting its clock', offset => {
    const datetime_local = `2026-09-02T08:00:00${offset}`;
    const result = parsePostNLTrackingResponse(payload([
      { category: 'Delivered', country_code: 'NL', datetime_local },
      { category: 'Processing', country_code: 'NL', datetime_local: '2026-09-01T10:00:00Z' },
    ]), number);
    expect(result.events?.[0]).toMatchObject({ provider_time_text: datetime_local, stage: 'delivered' });
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(result.events?.[0]).not.toHaveProperty('local_time');
    expect(result.events?.[1]?.time).toBe('2026-09-01T10:00:00+02:00');
    expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it('does not manufacture midnight from a calendar day', () => {
    const result = parsePostNLTrackingResponse(payload([{ category: 'Processing', country_code: 'NL', datetime_local: '2026-09-02' }]), number);
    expect(result.events?.[0]).toMatchObject({ provider_time_text: '2026-09-02' });
    expect(result.events?.[0]).not.toHaveProperty('time');
    expect(result.events?.[0]).not.toHaveProperty('local_time');
  });

  it('does not use an inconsistent country label to resolve a multi-zone country code', () => {
    const result = parsePostNLTrackingResponse(payload([{ category: 'Processing', country_code: 'US',
      country_name: 'Netherlands', datetime_local: '2026-09-02T08:00:00Z' }]), number);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-09-02T08:00:00' });
    expect(result.events?.[0]).not.toHaveProperty('time');
  });

  it('bounds the projected history and refuses excessive input', () => {
    const scans = Array.from({ length: 101 }, () => ({ category: 'Processing' }));
    expect(parsePostNLTrackingResponse(payload(scans), number).events).toHaveLength(100);
    expect(() => parsePostNLTrackingResponse(payload(Array(501).fill(scans[0])), number)).toThrow('excessive');
  });
});

describe('PostNL complete lookup budget', () => {
  it('stops on caller cancellation and on a deadline during authentication', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new PostNLTracker({ fetcher: unused }).fetch(POSTNL_WRONG_NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted();
      return jsonResponse({ access_token: 'visitor-token' });
    });
    await expect(new PostNLTracker({ fetcher: slow }).fetch(POSTNL_WRONG_NUMBER, { budgetMs: 20.5 })).rejects.toMatchObject({ kind: 'transport' });
    expect(slow).toHaveBeenCalledOnce();
  });

  it('cancels a rate-limit delay before starting another request', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429, headers: { 'retry-after': '6' } }));
    const pending = new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { signal: abort.signal });
    const rejected = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1);
    abort.abort();
    await rejected;
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('fails at once when the lookup has no time left for a pause', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith('/tracking-items')
      ? new Response('', { status: 429, headers: { 'Retry-After': '46' } }) : jsonResponse({ access_token: 'visitor-token' }));
    const started = performance.now();
    const error = await new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { budgetMs: 1_500 }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'rate_limited', message: 'PostNL tracking refused the request with HTTP 429 on the first try, asking to wait 46 s', retryAfterMs: 46_000 });
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/tracking-items'))).toHaveLength(1);
  });

  it.each([
    ['120', 'tracking', 'PostNL tracking refused the request with HTTP 429 on the first try, asking to wait 120 s', 120_000],
    [null, 'authentication', 'PostNL authentication refused the request with HTTP 429 on the first try, without saying how long to wait', undefined],
  ])('says how long PostNL asked to wait when it refuses a request as too many (Retry-After %s)', async (header, step, message, wait) => {
    const refusal = () => new Response('', { status: 429, headers: header === null ? {} : { 'Retry-After': header } });
    const fetcher = vi.fn<typeof fetch>(async (url) => step === 'authentication' || String(url).endsWith('/tracking-items')
      ? refusal() : jsonResponse({ access_token: 'visitor-token' }));
    const error = await new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER, { budgetMs: 1_500 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ kind: 'rate_limited', status: 429, message, retryAfterMs: wait });
    expect(retryAfterMsOf(error)).toBe(wait);
  });

  it.each([404, 410])('treats HTTP %s as endpoint failure rather than parcel absence', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Unavailable', { status }));
    await expect(new PostNLTracker({ fetcher }).fetch(POSTNL_WRONG_NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('PostNL domestic tracker', () => {
  const barcode = '3SABCD123456789';
  const observations = [
    { observationDate: '2026-05-12T08:38:33+02:00', observationCode: 'J05', description: 'Driver is en route' },
    { observationDate: '2026-05-12T07:48:27+02:00', observationCode: 'J01', description: 'Shipment has been sorted' },
    { observationDate: '2026-05-11T22:42:53+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    { observationDate: '2026-05-11T17:09:57.117+02:00', observationCode: 'A01', description: 'Shipment expected, but not yet arrived or processed at PostNL' },
  ];
  const collo = (fields: Record<string, unknown> = {}) => ({
    barcode, isDelivered: false, deliveryDate: null, statusPhase: { index: 3, message: 'Driver is en route' }, observations,
    recipient: { names: { personName: 'Synthetic Person' }, address: { street: 'Synthetic Street', houseNumber: '12', houseNumberSuffix: null, postalCode: '1234AB', town: 'SYNTHETIC TOWN' } },
    sender: { names: { companyName: 'Synthetic Shop', personName: 'Synthetic Clerk' }, address: { street: 'Sender Street', town: 'SENDER TOWN' } }, ...fields,
  });
  const reply = (...entries: Record<string, unknown>[]) => ({ colli: Object.fromEntries(entries.map((entry) => [String(entry.barcode), entry])) });
  const domesticUrl = (url: unknown) => String(url).startsWith('https://jouw.postnl.nl/');
  const notFound = { data: { items: [{ item: barcode, message: 'The shipment barcode was not found.', events: [] }] } };

  it('reads the observations and their stages, the recipient and the sender\'s name', () => {
    const result = parsePostNLDomesticResponse(reply(collo()), barcode);
    expect(result).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Driver is en route', last_update: '2026-05-12T08:38:33+02:00',
    });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['J05', 'out_for_delivery'], ['J01', 'in_transit'], ['B01', 'accepted'], ['A01', 'registered'],
    ]);
    expect(result).toMatchObject({ receiver_name: 'Synthetic Person', receiver_address: 'Synthetic Street 12\n1234AB SYNTHETIC TOWN',
      sender_name: 'Synthetic Shop' });
    for (const hidden of ['Synthetic Clerk', 'Sender Street', 'SENDER TOWN']) expect(JSON.stringify(result)).not.toContain(hidden);
    for (const hidden of ['Synthetic Person', 'Synthetic Street', 'SYNTHETIC TOWN']) expect(viewerText(result)).not.toContain(hidden);
    // An announced parcel and one addressed to a company, and a reply that names nobody.
    const announced = parsePostNLDomesticResponse(reply(collo({ observations: [], statusPhase: { index: 0, message: 'Shipment expected' },
      recipient: { names: { companyName: 'Example Company' }, address: { town: 'EXAMPLE TOWN' } } })), barcode);
    expect(announced).toMatchObject({ summary_only: true, receiver_name: 'Example Company', receiver_address: 'EXAMPLE TOWN' });
    const nobody = parsePostNLDomesticResponse(reply(collo({ recipient: null })), barcode);
    expect([nobody.receiver_name, nobody.receiver_address]).toEqual([undefined, undefined]);
    // A house number's suffix, a private sender, and what PostNL measured: grams and millimetres, or nothing.
    const measured = parsePostNLDomesticResponse(reply(collo({ sender: { names: { companyName: null, personName: 'Private Seller' } },
      recipient: { names: {}, address: { street: 'Synthetic Street', houseNumber: 12, houseNumberSuffix: 'A', town: 'SYNTHETIC TOWN' } },
      details: { dimensions: { height: 50, width: 210, depth: 265, weight: 260 } } })), barcode);
    expect(measured).toMatchObject({ receiver_address: 'Synthetic Street 12-A\nSYNTHETIC TOWN', sender_name: 'Private Seller',
      weight_kg: 0.26, dimensions_text: '26.5 × 21 × 5 cm' });
    const unmeasured = parsePostNLDomesticResponse(reply(collo({ sender: null, details: { dimensions: { height: 0, width: 210, depth: 265, weight: 0 } } })), barcode);
    for (const field of ['sender_name', 'weight_kg', 'dimensions_text']) expect(unmeasured).not.toHaveProperty(field);
    // The sorting scan and the pre-advice before PostNL has the shipment, by the labels the domestic tracker gives them.
    expect(statusMap.stage('J06', 'shipment sorted in sorting centre')).toBe('in_transit');
    expect(statusMap.stage('J01', 'Shipment has been sorted')).toBe('in_transit');
    expect(statusMap.stage('M02', 'Not yet processed by PostNL')).toBe('registered');
    expect(statusMap.stage('X01', 'Shipment is ready for transport to the country of destination')).toBe('in_transit');
    // The sender's drop-off at a PostNL parcel machine: PostNL's first scan, its acceptance.
    expect(statusMap.stage('C02', 'Scanned at PostNL self-service point')).toBe('accepted');
    // A parcel PostNL delivers abroad: the border, the destination's sorting centre, a round and a missed delivery.
    expect(statusMap.stage('Q12', 'Your parcel has crossed the border')).toBe('in_transit');
    // The destination expecting the parcel, in the second of that crossing, before it sorts it: on its way, not a pre-advice.
    expect(statusMap.stage('X09', 'Shipment expected, but not yet in sorting process')).toBe('in_transit');
    expect(statusMap.stage('X08', "Your parcel's at a sorting centre in the destination country")).toBe('in_transit');
    expect(statusMap.stage('X07', 'shipment sorted in country of destination')).toBe('in_transit');
    expect(statusMap.stage('X52', 'Your parcel is awaiting delivery in the destination country')).toBe('in_transit');
    // The destination's customs at work on the parcel, then its release to the post there.
    expect(statusMap.stage('X03', 'Arrived in destination country, customs clearance in progress')).toBe('customs');
    expect(statusMap.stage('X04', 'Shipment has been released from customs and forwarded to the addressee')).toBe('in_transit');
    expect(statusMap.stage('Y05', 'Your shipment is on its way to the recipient')).toBe('out_for_delivery');
    for (const missed of ['We missed you; we’ll try again', "We missed you; we'll try again"]) expect(statusMap.stage('Y10', missed)).toBe('failed_attempt');
    expect(statusMap.stage('Y02', 'We missed you; shipment not delivered')).toBe('failed_attempt');
    // A round that ended without a delivery on a wrong address.
    expect(statusMap.stage('Y01', 'Shipment not delivered; incorrect address')).toBe('failed_attempt');
    // PostNL's receipt in its shorter words, and a missed delivery whose parcel the driver then leaves at a PostNL point.
    expect(statusMap.stage('V50', 'Received by PostNL')).toBe('accepted');
    expect(statusMap.stage('K70', 'Delivery unsuccessful, shipment will go to PostNL outlet')).toBe('failed_attempt');
    expect(statusMap.stage('J21', 'Transferred to pick-up location')).toBe('ready_for_pickup');
    // Or the depot's planning desk keeps it after the missed delivery, for its next round or a PostNL point.
    expect(statusMap.stage('J30', "Held by PostNL's planning desk")).toBe('in_transit');
    expect(statusMap.stage('J31', 'Held at the sorting channel')).toBe('in_transit');
    // A round abroad put off in the evening to the next working day.
    expect(statusMap.stage('Y33', 'Delivery postponed until the following working day')).toBe('in_transit');
    // The driver taking the parcel to a PostNL point, in place of a full parcel locker too, and the parcel waiting there.
    expect(statusMap.stage('J42', 'No space in the parcel locker')).toBe('in_transit');
    expect(statusMap.stage('J55', 'Driver is en route to PostNL location')).toBe('in_transit');
    for (const code of ['J02', 'J12']) expect(statusMap.stage(code, 'Shipment to be collected at PostNL outlet')).toBe('ready_for_pickup');
    expect(statusMap.stage('X05', 'Shipment to be collected at pick-up location')).toBe('ready_for_pickup');
    const missed = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 3, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-12T10:30:00+02:00', observationCode: 'J21', description: 'Transferred to pick-up location' },
      { observationDate: '2026-05-12T09:40:00+02:00', observationCode: 'K70', description: 'Delivery unsuccessful, shipment will go to PostNL outlet' },
      { observationDate: '2026-05-12T07:50:00+02:00', observationCode: 'J05', description: 'Driver is en route' },
      { observationDate: '2026-05-11T20:00:00+02:00', observationCode: 'V50', description: 'Received by PostNL' },
    ] })), barcode);
    expect(missed).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', expected_delivery: null });
    expect(missed.events?.map((event) => [event.provider_code, event.stage]))
      .toEqual([['J21', 'ready_for_pickup'], ['K70', 'failed_attempt'], ['J05', 'out_for_delivery'], ['V50', 'accepted']]);
  });

  it('reads a receipt after PostNL already received the parcel as in transit, so a busy notice before it is not undone', () => {
    const result = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 2, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-12T20:10:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-12T05:00:00+02:00', observationCode: 'G03',
        description: 'It’s very busy. Please allow for slightly slower delivery times. We’ll deliver your parcel as soon as we can.' },
      { observationDate: '2026-05-11T18:05:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-11T15:30:00+02:00', observationCode: 'A01', description: 'Shipment expected, but not yet arrived or processed at PostNL' },
    ] })), barcode);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['B01', 'in_transit'], ['G03', 'in_transit'], ['B01', 'accepted'], ['A01', 'registered'],
    ]);
    // A receipt after the sender's drop-off at a parcel machine moves on from that acceptance too.
    const dropped = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 2, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-11T22:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-11T16:00:00+02:00', observationCode: 'C02', description: 'Scanned at PostNL self-service point' },
    ] })), barcode);
    expect(dropped.events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted']);
  });

  it("keeps a parcel locker's reminder to collect the parcel at the stage of the scan before it", () => {
    const result = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 4, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-12T17:20:00+02:00', observationCode: 'A27', description: 'Notifications: reminder 5 hours in parcel locker' },
      { observationDate: '2026-05-12T12:20:00+02:00', observationCode: 'J23', description: 'Shipment can be collected at the parcel locker' },
      { observationDate: '2026-05-11T22:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    ] })), barcode);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Notifications: reminder 5 hours in parcel locker', expected_delivery: null });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['A27', undefined], ['J23', 'ready_for_pickup'], ['B01', 'accepted']]);
    for (const hours of ['5 hours', '24 hours', '1 hour']) {
      expect(statusMapAnswer({ carrier: 'spring-gds', providerCode: 'A27', description: `Notifications: reminder ${hours} in parcel locker` }))
        .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    }
    expect(statusMapAnswer({ carrier: 'spring-gds', providerCode: 'A24', description: 'Notifications: reminder 24 hours in parcel machine' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    expect(statusMapAnswer({ carrier: 'spring-gds', providerCode: '1/transit', description: 'Notifications: reminder 5 hours in parcel locker' }).kind).not.toBe('intentional_gap');
    // The numbered reminder of a parcel left at a PostNL outlet, a day after.
    const outlet = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 4, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-13T09:32:00+02:00', observationCode: 'A25', description: 'Reminder service notifications (1)' },
      { observationDate: '2026-05-12T09:32:00+02:00', observationCode: 'J02', description: 'Shipment to be collected at PostNL outlet' },
      { observationDate: '2026-05-11T22:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    ] })), barcode);
    expect(outlet).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Reminder service notifications (1)' });
    expect(outlet.events?.map((event) => [event.provider_code, event.stage])).toEqual([['A25', undefined], ['J02', 'ready_for_pickup'], ['B01', 'accepted']]);
    expect(statusMapAnswer({ carrier: 'spring-gds', providerCode: 'A25', description: 'Reminder service notifications (2)' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });

  it('reads a parcel nobody collected at its PostNL outlet as on its way back, from the scan that says so', () => {
    const result = withReturnStates(parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 4, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-20T09:05:00+02:00', observationCode: 'H03', description: 'Shipment not collected, return to sender' },
      { observationDate: '2026-05-12T09:32:00+02:00', observationCode: 'J02', description: 'Shipment to be collected at PostNL outlet' },
      { observationDate: '2026-05-11T22:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    ] })), barcode));
    expect(result.events?.map((event) => [event.provider_code, event.stage, event.return_state]))
      .toEqual([['H03', 'exception', 'under_way'], ['J02', 'ready_for_pickup', undefined], ['B01', 'accepted', undefined]]);
  });

  it('leaves out the marks that say nothing to a reader and keeps the stage of the scan before a notice that names no step', () => {
    const result = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 2, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-12T09:10:00+02:00', observationCode: 'Y07', description: 'Sorry, delivery time has been updated' },
      { observationDate: '2026-05-12T08:21:30+02:00', observationCode: 'K50', description: 'RCS notice' },
      { observationDate: '2026-05-12T08:21:25+02:00', observationCode: 'K33', description: 'empty' },
      { observationDate: '2026-05-12T08:21:15+02:00', observationCode: 'X15', description: '' },
      { observationDate: '2026-05-12T08:20:49+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-12T06:33:23+02:00', observationCode: 'J42', description: 'No space in the parcel locker' },
      { observationDate: '2026-05-11T22:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    ] })), barcode);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Sorry, delivery time has been updated' });
    expect(result.events?.map((event) => [event.provider_code, event.stage]))
      .toEqual([['Y07', undefined], ['B01', 'in_transit'], ['J42', 'in_transit'], ['B01', 'accepted']]);
    for (const [providerCode, description] of [['K50', 'RCS notice'], ['K33', 'empty'], ['Y07', 'Sorry, delivery time has been updated'], ['Y08', 'Sorry, delivery time has been updated'],
      ['A04', 'PIOS notice'],
      ['A18', 'Initial calculation of ETA'], ['A94', 'Delivery changed by customer'],
      ['P12', 'Shipment to be relabelled due to incorrect data. Please use the original (3S) tracking code only']] as const) {
      expect(statusMapAnswer({ carrier: 'spring-gds', providerCode, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    }
  });

  it('keeps a parcel PostNL still expects at that stage after the recipient changes its delivery', () => {
    const result = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 0, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-12T16:34:00+02:00', observationCode: 'A94', description: 'Delivery changed by customer' },
      { observationDate: '2026-05-12T14:47:13+02:00', observationCode: 'A01', description: 'Shipment expected, but not yet arrived or processed at PostNL' },
    ] })), barcode);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Delivery changed by customer' });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['A94', undefined], ['A01', 'registered']]);
  });

  it('reads PostNL acceptance by its status number, as a universal provider rewords it', () => {
    expect(statusMap.stage('3116/transit', 'Arrive at transit country or district')).toBe('accepted');
    expect(statusMap.stage('173/transit', 'Synthetic relayed wording')).toBe('accepted');
    expect(statusMap.stage('301/transit', 'Arrive at transit country or district')).toBe('in_transit');
    // The destination country's arrival (status 134) relayed without its category.
    expect(statusMap.stage(null, 'The item has arrived in the country of destination.')).toBe('in_transit');
    for (const wording of ['The item is on transport to the country of destination', 'The consignment has arrived in the country of destination',
      'The item has been processed in the country of destination']) expect(statusMap.stage(null, wording), wording).toBe('in_transit');
    // The shipper's own steps and PostNL's processing, relayed so too, as their categories stage them.
    for (const [status, category, wording, stage] of [['1233', 'Pre-advised', 'The item is pre-advised to PostNL', 'registered'],
      ['2004', 'Preparing', 'The Item is at the shippers warehouse', 'registered'], ['1239', 'Preparing', 'The item is ready for shipment', 'registered'],
      ['3033', 'Transit', 'The item is being processed', 'in_transit']] as const) {
      expect(statusMap.stage(null, wording), wording).toBe(stage);
      expect(postNLStatus(category, wording, status)?.stage, wording).toBe(stage);
    }
    // Customs' work on it is not PostNL's, and the bulk's acceptance can follow a flight: the words and the history say.
    for (const wording of ['The item is being processed by customs', 'The shipment is handed over in bulk final acceptance of the item to be confirmed']) {
      expect(statusMap.stage(null, wording), wording).toBeUndefined();
    }
    expect(postNLStatus('Transit', 'Synthetic relayed wording', '3116')).toEqual({ status: 'in_transit', stage: 'accepted' });
  });

  it('reads the sorting centre\'s processing under Preparing, and the item readied after it, as in transit, and the category\'s other statuses as registered', () => {
    expect(statusMap.stage('3179/preparing', 'Item is being processed')).toBe('in_transit');
    // Status 2024 follows the hub's processing: a universal provider's copy of it, without the history, reads the same.
    expect(statusMap.stage('2024/preparing', 'The item is ready for transport to the last mile carrier')).toBe('in_transit');
    expect(postNLStatus('Preparing', 'Item is being processed', '3179')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(statusMap.stage('1239/preparing', 'The item is ready for shipment')).toBe('registered');
    // Ready at the shipper's, it still waits to be shipped; after a movement it is ready to go on.
    expect(['registered', 'in_transit'].map((stage) => scanTemplate('spring-gds', { providerCode: '1239/preparing',
      description: 'The item is ready for shipment', stage })?.id)).toEqual(['awaiting_sender', 'ready_for_transport']);
    expect(statusMap.stage('2004/preparing', 'The Item is at the shippers warehouse')).toBe('registered');
  });

  it('dates the delivery the observations leave out, and only when PostNL says it happened', () => {
    const delivered = parsePostNLDomesticResponse(reply(collo({
      isDelivered: true, deliveryDate: '2026-05-12T11:21:20+02:00', statusPhase: { index: 4, message: 'Shipment in letterbox' },
    })), barcode);
    expect(delivered).toMatchObject({ status: 'delivered', delivered_at: '2026-05-12T11:21:20+02:00', last_status_text: 'Shipment in letterbox' });
    expect(delivered.events?.[0]).toEqual({ time: '2026-05-12T11:21:20+02:00', description: 'Shipment in letterbox', stage: 'delivered', stage_source: 'carrier_map' });
    // Delivered without a date: no delivery time is guessed from the driver's last scan.
    const undated = parsePostNLDomesticResponse(reply(collo({ isDelivered: true, statusPhase: { index: 4, message: 'Shipment in letterbox' } })), barcode);
    expect(undated).toMatchObject({ status: 'delivered', last_update: '2026-05-12T08:38:33+02:00' });
    expect(undated.delivered_at).toBeUndefined();
    // The phase alone, as for a parcel waiting at a pick-up point, is not a delivery.
    expect(parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 4, message: 'Synthetic phase' } })), barcode).status).toBe('out_for_delivery');
  });

  it("reads PostNL's export record on its UTC digits and the destination's scans on that country's clock", () => {
    const abroad = [
      { observationDate: '2026-11-30T14:10:00+01:00', observationCode: 'X04', description: 'Shipment has been released from customs and forwarded to the addressee' },
      { observationDate: '2026-11-30T14:10:00+01:00', observationCode: 'X03', description: 'Arrived in destination country, customs clearance in progress' },
      { observationDate: '2026-11-29T09:05:00+01:00', observationCode: 'X02', description: 'Yes! Your shipment has arrived in the destination country' },
      { observationDate: '2026-11-26T22:40:08.427+01:00', observationCode: 'X01', description: 'Shipment is ready for transport to the country of destination' },
      { observationDate: '2026-11-25T12:00:00+01:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    ];
    const times = (destination: string) => parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 3, message: 'Synthetic phase' },
      observations: abroad })), barcode, destination).events?.map((event) => [event.provider_code, event.time, event.time_zone_basis]);
    // The destination posts state the export at X01's digits in UTC, an hour after the +01:00 label. Finland keeps one clock.
    expect(times('FI')).toEqual([
      ['X04', '2026-11-30T14:10:00+02:00', 'destination'], ['X03', '2026-11-30T14:10:00+02:00', 'destination'],
      ['X02', '2026-11-29T09:05:00+02:00', 'destination'], ['X01', '2026-11-26T22:40:08.427Z', 'carrier'],
      ['B01', '2026-11-25T12:00:00+01:00', undefined],
    ]);
    expect(parsePostNLDomesticResponse(reply(collo({ observations: abroad })), barcode, 'FI').events?.[0])
      .toMatchObject({ local_time: '2026-11-30T14:10:00', time_zone: 'Europe/Helsinki' });
    // Mail from the Netherlands enters Russia through Moscow's exchange offices: Russia's scans are on Moscow's clock.
    expect(times('RU')?.slice(0, 3)).toEqual([['X04', '2026-11-30T14:10:00+03:00', 'destination'],
      ['X03', '2026-11-30T14:10:00+03:00', 'destination'], ['X02', '2026-11-29T09:05:00+03:00', 'destination']]);
    // Spain's islands keep a clock of their own: its scans keep PostNL's label.
    expect(times('ES')?.slice(0, 3).map(([, time]) => time)).toEqual(
      ['2026-11-30T14:10:00+01:00', '2026-11-30T14:10:00+01:00', '2026-11-29T09:05:00+01:00']);
  });

  it('reads a release from customs after the customs scan of its second, whichever list names it', () => {
    const customs = { observationDate: '2026-12-09T20:30:00+01:00', observationCode: 'X03', description: 'Arrived in destination country, customs clearance in progress' };
    const release = { observationDate: '2026-12-09T20:30:00+01:00', observationCode: 'X04', description: 'Shipment has been released from customs and forwarded to the addressee' };
    const result = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 3, message: 'Synthetic phase' }, observations: [customs],
      analyticsInfo: { allObservations: [customs, release] } })), barcode, 'RU');
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: release.description });
    expect(result.events?.map((event) => event.provider_code)).toEqual(['X04', 'X03']);
  });

  it("reads the destination's round and its new delivery time on that country's clock, as its other scans", () => {
    const abroad = [
      { observationDate: '2026-11-30T12:30:00+01:00', observationCode: 'Y07', description: 'Sorry, delivery time has been updated' },
      { observationDate: '2026-11-30T12:30:00+01:00', observationCode: 'Y05', description: 'Your shipment is on its way to the recipient' },
      { observationDate: '2026-11-29T09:05:00+01:00', observationCode: 'X02', description: 'Yes! Your shipment has arrived in the destination country' },
    ];
    const times = (destination: string) => parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 3, message: 'Synthetic phase' },
      observations: abroad })), barcode, destination).events?.map((event) => [event.provider_code, event.time, event.time_zone_basis]);
    // Singapore's round under Amsterdam's label would fall seven hours after the minute it was written.
    expect(times('SG')).toEqual([['Y07', '2026-11-30T12:30:00+08:00', 'destination'], ['Y05', '2026-11-30T12:30:00+08:00', 'destination'],
      ['X02', '2026-11-29T09:05:00+08:00', 'destination']]);
    // A round at home keeps the label.
    expect(times('NL')?.[1]).toEqual(['Y05', '2026-11-30T12:30:00+01:00', undefined]);
  });

  it("reads the destination's sorting, delivery office and pickup point on that country's clock, and its delivery", () => {
    const abroad = [
      { observationDate: '2026-11-30T14:20:00+01:00', observationCode: 'Z01', description: 'Shipment has been delivered' },
      { observationDate: '2026-11-30T09:00:00+01:00', observationCode: 'Y01', description: 'Shipment is on its way to the recipient' },
      { observationDate: '2026-11-29T20:15:00+01:00', observationCode: 'X08', description: 'Shipment has arrived at the delivery office' },
      { observationDate: '2026-11-29T08:30:00+01:00', observationCode: 'X07', description: 'Shipment has been sorted' },
      { observationDate: '2026-11-28T23:00:00+01:00', observationCode: 'X19', description: 'Shipment has crossed the border' },
    ];
    const read = (destination: string, observations: unknown[] = abroad) => parsePostNLDomesticResponse(reply(collo({ isDelivered: true,
      deliveryDate: '2026-11-30T14:20:00+01:00', statusPhase: { index: 4, message: 'Shipment has been delivered' }, observations })), barcode, destination);
    const bulgaria = read('BG');
    expect(bulgaria.events?.map((event) => [event.provider_code, event.time, event.stage === 'delivered'])).toEqual([
      ['Z01', '2026-11-30T14:20:00+02:00', true], ['Y01', '2026-11-30T09:00:00+02:00', false], ['X08', '2026-11-29T20:15:00+02:00', false],
      ['X07', '2026-11-29T08:30:00+02:00', false], ['X19', '2026-11-28T23:00:00+01:00', false],
    ]);
    // The delivery is the scan's, not a second one at the label's instant.
    expect(bulgaria).toMatchObject({ status: 'delivered', delivered_at: '2026-11-30T14:20:00+02:00', last_update: '2026-11-30T14:20:00+02:00',
      destination_country: 'BG' });
    // Without a delivery scan the dated delivery is added, on the same clock.
    expect(read('SG', abroad.slice(1)).events?.[0]).toEqual({ time: '2026-11-30T14:20:00+08:00', local_time: '2026-11-30T14:20:00', time_zone: 'Asia/Singapore',
      time_zone_basis: 'destination', description: 'Shipment has been delivered', stage: 'delivered', stage_source: 'carrier_map' });
    // The United States keep several clocks: the wall clock is given alone, and the delivery still leads.
    const states = read('US');
    expect(states.events?.map((event) => [event.provider_code, event.time, event.local_time])).toEqual([
      ['Z01', undefined, '2026-11-30T14:20:00'], ['Y01', undefined, '2026-11-30T09:00:00'], ['X08', undefined, '2026-11-29T20:15:00'],
      ['X07', undefined, '2026-11-29T08:30:00'], ['X19', '2026-11-28T23:00:00+01:00', undefined],
    ]);
    expect(states).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-11-30T14:20:00' });
    expect(states.delivered_at).toBeUndefined();
    // A return's scan is not the destination's: the label stands, as within the Netherlands.
    const returned = { observationDate: '2026-12-08T10:00:00+01:00', observationCode: 'Z15', description: 'Shipment returned to sender' };
    expect(read('GB', [returned, ...abroad]).events?.find((event) => event.provider_code === 'Z15')?.time).toBe('2026-12-08T10:00:00+01:00');
    expect(read('NL')).toMatchObject({ delivered_at: '2026-11-30T14:20:00+01:00' });
    expect(read('NL').destination_country).toBeUndefined();
  });

  it('reads the observations the reply keeps only for its analytics, without the notes on changing the delivery', () => {
    // A parcel bound abroad: the reply's own list stops at the transport, the analytics list, oldest first, goes on to the border.
    const all = [
      { observationDate: '2026-05-04T10:00:00+02:00', observationCode: 'A98', description: 'Pre-alerted shipment enriched by PostNL management.' },
      { observationDate: '2026-05-04T10:00:00.250+02:00', observationCode: 'A01', description: 'Shipment expected, but not yet arrived or processed at PostNL' },
      { observationDate: '2026-05-04T10:00:02.500+02:00', observationCode: 'A95', description: 'Delivery cannot be changed' },
      { observationDate: '2026-05-05T12:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-05T12:00:00+02:00', observationCode: 'P13', description: 'Shipment checked. Additional payment completed' },
      { observationDate: '2026-05-05T21:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-06T18:00:00.500+02:00', observationCode: 'X17', description: 'Shipment weighed and weight determined at IMEC.' },
      { observationDate: '2026-05-08T06:00:00.750+02:00', observationCode: 'X01', description: 'Shipment is ready for transport to the country of destination' },
      { observationDate: '2026-05-11T15:00:00+02:00', observationCode: 'X19', description: 'Your parcel has crossed the border' },
    ];
    const abroad = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 99, message: 'Your parcel has crossed the border' },
      observations: [all[7], all[3], all[1]], analyticsInfo: { allObservations: all, features: [] } })), barcode);
    expect(abroad).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Your parcel has crossed the border', last_update: '2026-05-11T15:00:00+02:00' });
    expect(abroad.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['X19', 'in_transit'], ['X01', 'in_transit'], ['X17', 'in_transit'], ['B01', 'in_transit'], ['B01', 'accepted'], ['P13', 'accepted'],
      ['A01', 'registered'], ['A98', 'registered'],
    ]);
    // The check of the postage paid, in the same second as the receipt, leaves the parcel accepted.
    const checked = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 2, message: 'Synthetic phase' },
      observations: [all[3], all[1]], analyticsInfo: { allObservations: all.slice(0, 5) } })), barcode);
    expect(checked).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_update: '2026-05-05T12:00:00+02:00' });
    // The delivery the analytics list reports at the delivery's instant is not added again.
    const delivered = parsePostNLDomesticResponse(reply(collo({ isDelivered: true, deliveryDate: '2026-05-12T11:21:20+02:00',
      statusPhase: { index: 4, message: 'Shipment in letterbox' }, analyticsInfo: { allObservations: [...observations].reverse().concat([
        { observationDate: '2026-05-12T07:49:00+02:00', observationCode: 'J40', description: 'Pre-alerted and sorted on journey' },
        { observationDate: '2026-05-12T08:38:33+02:00', observationCode: 'A19', description: 'ETA changed' },
        { observationDate: '2026-05-12T11:21:20+02:00', observationCode: 'I11', description: 'Shipment in letterbox' },
      ]) } })), barcode);
    expect(delivered).toMatchObject({ status: 'delivered', delivered_at: '2026-05-12T11:21:20+02:00', last_status_text: 'Shipment in letterbox' });
    expect(delivered.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['I11', 'delivered'], ['J05', 'out_for_delivery'], ['J40', 'in_transit'], ['J01', 'in_transit'], ['B01', 'accepted'], ['A01', 'registered'],
    ]);
    // The depot's planning desk and the sort into a round in PostNL's own words, which results say plainly: the map stages both.
    const held = parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 2, message: 'Shipment held by Planning Desk' }, observations: [
      { observationDate: '2026-05-12T19:05:00+02:00', observationCode: 'J30', description: 'Shipment held by Planning Desk' },
      { observationDate: '2026-05-12T07:49:00+02:00', observationCode: 'J40', description: 'Pre-alerted and sorted on journey' },
      ...observations,
    ] })), barcode);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(held.events?.filter((event) => /^J[34]0$/.test(event.provider_code ?? '')).map((event) => [event.provider_code, event.stage, event.stage_source]))
      .toEqual([['J30', 'in_transit', 'carrier_map'], ['J40', 'in_transit', 'carrier_map']]);
    // Abroad, the post there can report a delivery, take it back and deliver later the same day: the map stages both.
    const twice = parsePostNLDomesticResponse(reply(collo({ isDelivered: true, deliveryDate: '2026-05-20T18:10:00+02:00', observations: [
      { observationDate: '2026-05-20T18:10:00+02:00', observationCode: 'Z01', description: 'Yes! Your shipment has been delivered to the recipient' },
      { observationDate: '2026-05-20T15:30:00+02:00', observationCode: 'Z01', description: 'Yes! Your shipment has been delivered to the recipient' },
      { observationDate: '2026-05-04T09:00:00+02:00', observationCode: 'A71', description: 'Shipment registered' },
    ] })), barcode, 'BR');
    expect(twice).toMatchObject({ status: 'delivered' });
    expect(twice.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['Z01', 'delivered', 'carrier_map'], ['Z01', 'delivered', 'carrier_map'], ['A71', 'registered', 'carrier_map']]);
    // Registered again on the way, minutes before a second receipt: the finished answer keeps the parcel in transit.
    const again = finishAdapterAnswer('spring-gds', parsePostNLDomesticResponse(reply(collo({ statusPhase: { index: 2, message: 'Synthetic phase' }, observations: [
      { observationDate: '2026-05-06T21:04:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
      { observationDate: '2026-05-06T21:00:00+02:00', observationCode: 'A03', description: 'Shipment registered' },
      { observationDate: '2026-05-05T12:00:00+02:00', observationCode: 'B01', description: 'Shipment received by PostNL' },
    ] })), barcode));
    expect(again.events?.map((event) => [event.provider_code, event.stage])).toEqual([['B01', 'in_transit'], ['A03', 'in_transit'], ['B01', 'accepted']]);
    // An analytics list of another shape leaves the reply's own list alone.
    for (const analyticsInfo of [{ allObservations: [null] }, { allObservations: {} }, 'Synthetic']) {
      expect(parsePostNLDomesticResponse(reply(collo({ analyticsInfo })), barcode).events?.map((event) => event.provider_code)).toEqual(['J05', 'J01', 'B01', 'A01']);
    }
  });

  it('names the point a parcel waits at or was collected from, from its page', () => {
    // A parcel machine, whose reply carries its hours, its coordinates and a house number's addition.
    const retailDeliveryLocation = { locationId: '999999', partnerId: 'EXAMPLE-01', locationName: 'Pakketautomaat', coordinate: { latitude: 52.1, longitude: 5.1 },
      address: { street: 'Voorbeeldstraat', houseNumber: '7', houseNumberSuffix: 'bij', postalCode: '1234ZZ', town: 'VOORBEELDSTAD', country: 'NL' },
      businessHours: [{ day: 1, hours: [{ from: '06:00', to: '23:00' }] }] };
    const waiting = [{ observationDate: '2026-05-12T11:24:00+02:00', observationCode: 'J23', description: 'Shipment can be collected at the parcel locker' }, ...observations];
    const point = 'Pakketautomaat\nVoorbeeldstraat 7-bij\n1234ZZ VOORBEELDSTAD';
    const atPoint = parsePostNLDomesticResponse(reply(collo({ observations: waiting, retailDeliveryLocation })), barcode);
    expect(atPoint).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point });
    expect(JSON.stringify(atPoint)).not.toMatch(/999999|23:00|52\.1/);
    // Collected there, or brought to the door after all; and one still on its way there, which waits nowhere yet.
    const delivered = { observations: waiting, retailDeliveryLocation, isDelivered: true, deliveryDate: '2026-05-13T10:00:00+02:00' };
    expect(parsePostNLDomesticResponse(reply(collo({ ...delivered, isPickedUpAtRetailLocation: true })), barcode).pickup_point).toBe(point);
    expect(parsePostNLDomesticResponse(reply(collo({ ...delivered, isPickedUpAtRetailLocation: false })), barcode).pickup_point).toBeUndefined();
    expect(parsePostNLDomesticResponse(reply(collo({ retailDeliveryLocation })), barcode).pickup_point).toBeUndefined();
    // A point named without its address, an address without its name, and a reply without a point.
    const at = (location: unknown) => parsePostNLDomesticResponse(reply(collo({ observations: waiting, retailDeliveryLocation: location })), barcode).pickup_point;
    expect(at({ locationName: 'Example Shop', address: null })).toBe('Example Shop');
    expect(at({ locationName: '', address: { street: 'Voorbeeldstraat', houseNumber: '7', houseNumberSuffix: null, town: 'VOORBEELDSTAD' } })).toBe('Voorbeeldstraat 7\nVOORBEELDSTAD');
    expect(at(null)).toBeUndefined();
    // The international tracker's newer scan keeps the point while the item waits there or once it was collected, not once it moves on.
    const abroad = (stage: Stage): CarrierResult => ({ status: 'in_transit', current_stage: stage, last_status_text: 'Example', last_update: null,
      events: [{ time: '2026-05-14T10:00:00+02:00', description: 'Example', stage }] });
    expect(mergePostNLTrackers(atPoint, abroad('ready_for_pickup')).pickup_point).toBe(point);
    expect(mergePostNLTrackers(atPoint, abroad('delivered')).pickup_point).toBe(point);
    expect(mergePostNLTrackers(atPoint, abroad('in_transit')).pickup_point).toBeUndefined();
  });

  it('reads the delivery slot or day until delivery or a pick-up point', () => {
    const slot = { type: 'Specific', start: '2026-05-12T14:30:00+02:00', end: '2026-05-12T16:30:00+02:00', minutesOverdue: null };
    const onTheWay = parsePostNLDomesticResponse(reply(collo({ eta: slot })), barcode);
    expect(onTheWay).toMatchObject({ expected_delivery_from: '2026-05-12T14:30:00+02:00', expected_delivery: '2026-05-12T16:30:00+02:00' });
    expect(onTheWay.unread_estimates).toBeUndefined();
    const day = parsePostNLDomesticResponse(reply(collo({ eta: { type: 'WholeDay', start: '2026-05-12T00:00:00+02:00', end: '2026-05-12T23:59:00+02:00' } })), barcode);
    expect(day.expected_delivery).toBe('2026-05-12');
    expect(day.expected_delivery_from).toBeUndefined();
    // Days: from the first day's midnight to the last day's end, read by their days.
    const days = parsePostNLDomesticResponse(reply(collo({ eta: { type: 'MultipleDaySpan', start: '2026-05-12T00:00:00+02:00', end: '2026-05-14T23:59:59+02:00', minutesOverdue: null } })), barcode);
    expect(days).toMatchObject({ expected_delivery_from: '2026-05-12', expected_delivery: '2026-05-14' });
    expect(days.unread_estimates).toBeUndefined();
    // An announced parcel keeps its slot too.
    const announced = { index: 0, message: 'Shipment expected, but not yet arrived or processed at PostNL' };
    expect(parsePostNLDomesticResponse(reply(collo({ observations: [], statusPhase: announced, eta: slot })), barcode).expected_delivery)
      .toBe('2026-05-12T16:30:00+02:00');
    // PostNL keeps the slot after delivery and at a pick-up point.
    for (const fields of [{ isDelivered: true, deliveryDate: '2026-05-12T15:02:00+02:00' }, { isAtRetailLocation: true }]) {
      const settled = parsePostNLDomesticResponse(reply(collo({ eta: slot, ...fields })), barcode);
      expect(settled.expected_delivery).toBeNull();
      expect(settled.expected_delivery_from).toBeUndefined();
    }
    // Minutes past the slot are the time since its end, which the slot already says.
    const overdue = parsePostNLDomesticResponse(reply(collo({ eta: { ...slot, minutesOverdue: 34 } })), barcode);
    expect(overdue).toMatchObject({ expected_delivery_from: '2026-05-12T14:30:00+02:00', expected_delivery: '2026-05-12T16:30:00+02:00' });
    expect(overdue.unread_estimates).toBeUndefined();
    // Other types go to unread_estimates, with their minutes past.
    const other = parsePostNLDomesticResponse(reply(collo({ eta: { type: 'Synthetic', start: '2026-05-12T14:30:00+02:00' } })), barcode);
    expect(other).toMatchObject({ expected_delivery: null, unread_estimates: ['eta', 'eta.type', 'eta.start'],
      unread_estimate_values: { 'eta.type': 'Synthetic', 'eta.start': '2026-05-12T14:30:00+02:00' } });
    expect(parsePostNLDomesticResponse(reply(collo({ eta: { type: 'Synthetic', start: '2026-05-12T14:30:00+02:00', minutesOverdue: 25 } })), barcode)
      .unread_estimates).toEqual(['eta', 'eta.type', 'eta.start', 'eta.minutesOverdue']);
    expect(parsePostNLDomesticResponse(reply(collo()), barcode)).toMatchObject({ expected_delivery: null });
    // PostNL's `Unknown` has no start or end: there is no estimate to read.
    const unknown = parsePostNLDomesticResponse(reply(collo({ eta: { type: 'Unknown', start: null, end: null, minutesOverdue: null } })), barcode);
    expect(unknown.expected_delivery).toBeNull();
    expect(unknown.unread_estimates).toBeUndefined();
  });

  it('keeps an announced parcel as a summary, and a parcel without scans as no history', () => {
    const announced = { index: 0, message: 'Shipment expected, but not yet arrived or processed at PostNL' };
    expect(parsePostNLDomesticResponse(reply(collo({ observations: [], statusPhase: announced })), barcode))
      .toMatchObject({ status: 'pending', current_stage: 'registered', summary_only: true, events: [] });
    expect(() => parsePostNLDomesticResponse(reply(collo({ observations: [], statusPhase: { index: 2, message: 'Synthetic phase' } })), barcode))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads an empty reply as unknown rather than absent, and refuses another barcode or a changed shape', () => {
    expect(() => parsePostNLDomesticResponse({ colli: {} }, barcode)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parsePostNLDomesticResponse(reply(collo({ barcode: '3SABCD123456780' })), barcode)).toThrow('different or ambiguous');
    expect(() => parsePostNLDomesticResponse({ colli: [] }, barcode)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostNLDomesticResponse(reply(collo({ observations: {} })), barcode)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePostNLDomesticResponse(reply(collo({ observations: [null] })), barcode)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('asks the domestic tracker first with a Dutch postcode, sent without its space', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(reply(collo())));
    const tracker = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.track({ number: barcode, postcode: '1234 ab' }, {})).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://jouw.postnl.nl/track-and-trace/api/trackAndTrace/${barcode}-NL-1234AB?language=en`);
  });

  it('asks the domestic tracker about a fourteen-character barcode too', async () => {
    const fourteen = '3SABCD12345678';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(reply(collo({ barcode: fourteen }))));
    const tracker = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.track({ number: fourteen, postcode: '1234AB' }, {})).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://jouw.postnl.nl/track-and-trace/api/trackAndTrace/${fourteen}-NL-1234AB?language=en`);
  });

  it('asks for the postcode of a barcode the international tracker cannot read, once neither tracker shows it', async () => {
    const thirteen = '3SABCD1234567';
    const incorrect = { data: { items: [{ item: thirteen, message: 'The shipment barcode was incorrect.', events: [] }] } };
    const answering = (domestic: () => Response) => new PostNLTracker({ fetcher: vi.fn<typeof fetch>().mockImplementation(async (url) => (
      domesticUrl(url) ? domestic() : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(incorrect))) });
    await expect(answering(() => jsonResponse({ colli: {} })).fetch(thirteen)).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    // Nothing under the barcode and postcode: neither tracker says that PostNL lists the parcel.
    await expect(answering(() => jsonResponse({ colli: {} })).fetch(thirteen, {}, '1234AB')).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(answering(() => jsonResponse({ colli: {} })).fetch(thirteen, {}, '10115')).rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    // The domestic tracker's own failure stands.
    await expect(answering(() => new Response('', { status: 503 })).fetch(thirteen, {}, '1234AB')).rejects.toMatchObject({ kind: 'maintenance' });
  });

  it('asks the domestic tracker about a postal item from abroad only with its postcode', async () => {
    const item = 'CB999999987GB';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(reply(collo({ barcode: item }))));
    const tracker = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.track({ number: item, postcode: '1234AB' }, {})).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://jouw.postnl.nl/track-and-trace/api/trackAndTrace/${item}-NL-1234AB?language=en`);
    // Without one nobody is asked, as the international tracker calls the number incorrect, and no postcode is asked for:
    // it says nothing of the parcel, neither that PostNL holds it nor that it does not.
    const silent = vi.fn<typeof fetch>();
    for (const postcode of [undefined, '10115']) {
      await expect(new PostNLTracker({ fetcher: silent }).fetch(item, {}, postcode)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'tracker_not_listed' });
    }
    expect(silent).not.toHaveBeenCalled();
    // With one the domestic tracker does not find, the international one is not asked either.
    const missed = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse({ colli: {} }));
    await expect(new PostNLTracker({ fetcher: missed }).fetch(item, {}, '1234AB')).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(missed).toHaveBeenCalledOnce();
    const incorrect = { data: { items: [{ item, message: 'The shipment barcode was incorrect.', events: [] }] } };
    // A number that fails the S10 check digit is not sent to the domestic tracker.
    const unchecked = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).endsWith('/token')
      ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(incorrect)));
    await new PostNLTracker({ fetcher: unchecked }).fetch('CB999999980GB', {}, '1234AB').catch(() => undefined);
    expect(unchecked.mock.calls.some(([url]) => domesticUrl(url))).toBe(false);
  });

  it("asks the domestic tracker with another country's postcode given with that country, as PostNL's page does", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? jsonResponse(reply(collo()))
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(notFound)));
    const tracker = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    for (const [postcode, postcodeCountry, key] of [['28001', 'es', 'ES-28001'], ['00-950', 'PL', 'PL-00950'], ['1234 ab', 'NL', 'NL-1234AB']]) {
      fetcher.mockClear();
      await expect(tracker.track({ number: barcode, postcode, postcodeCountry }, {})).resolves.toMatchObject({ status: 'out_for_delivery' });
      expect(String(fetcher.mock.calls[0]![0])).toBe(`https://jouw.postnl.nl/track-and-trace/api/trackAndTrace/${barcode}-${key}?language=en`);
      // Bound abroad, the parcel is asked of the international tracker too; within the Netherlands it is on the domestic one alone.
      expect(fetcher.mock.calls.some(([url]) => String(url).startsWith('https://postnl.post/'))).toBe(postcodeCountry !== 'NL');
    }
  });

  it('asks under the country that alone writes a postcode that way when another was given with it', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? jsonResponse(reply(collo()))
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(notFound)));
    const tracker = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    for (const [postcode, postcodeCountry, key] of [
      ['1000-001', 'GB', 'PT-1000001'], ['1000-001', 'BE', 'PT-1000001'], ['1000-001', undefined, 'PT-1000001'], ['1234 AB', 'DE', 'NL-1234AB'],
      // A layout several countries write goes with the country given.
      ['1000001', 'PT', 'PT-1000001'], ['1000', 'BE', 'BE-1000'], ['SW1A 1AA', 'GB', 'GB-SW1A1AA'], ['100-0001', 'JP', 'JP-1000001'],
    ]) {
      fetcher.mockClear();
      await expect(tracker.track({ number: barcode, postcode, postcodeCountry }, {})).resolves.toMatchObject({ status: 'out_for_delivery' });
      expect(String(fetcher.mock.calls[0]![0])).toBe(`https://jouw.postnl.nl/track-and-trace/api/trackAndTrace/${barcode}-${key}?language=en`);
    }
  });

  it("adds the international tracker's scans to the domestic answer for a 3S parcel bound abroad", async () => {
    const received = { observationDate: '2026-12-01T18:00:00+01:00', observationCode: 'B01', description: 'Shipment received by PostNL' };
    const home = reply(collo({ statusPhase: { index: 2, message: 'Synthetic phase' }, observations: [received] }));
    const events = [
      { category: 'Processing', country_code: 'BE', status: 31, datetime_local: '2026-12-03T06:10:00Z', status_description: 'The item is at the sorting centre' },
      { category: 'Pre-advised', country_code: null, status: 1233, datetime_local: '2026-11-30T17:45:00Z', status_description: 'The item is pre-advised to PostNL' },
    ];
    const international = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? jsonResponse(home)
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' })
        : jsonResponse({ data: { items: [{ item: barcode, destination_code: 'BE', events }] } })));
    const now = () => new Date('2026-12-04T12:00:00Z');
    const merged = await new PostNLTracker({ fetcher: international, now }).fetch(barcode, {}, '1000', 'BE');
    expect(merged.events?.map((event) => event.provider_code)).toEqual(['31/processing', 'B01', '1233/pre-advised']);
    expect(merged).toMatchObject({ last_status_text: 'The item is at the sorting centre', destination_country: 'BE' });
  });

  it('asks the international tracker when the domestic one finds nothing, and keeps the postcode out of errors', async () => {
    const intl = jsonResponse({ data: { items: [{ item: barcode, events: [{ category: 'Processing', datetime_local: '2026-05-11T12:00:00Z', country_code: 'NL' }] }] } });
    const found = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? jsonResponse({ colli: {} })
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : intl));
    await expect(new PostNLTracker({ fetcher: found }).fetch(barcode, {}, '1234AB')).resolves.toMatchObject({ status: 'in_transit' });
    expect(found).toHaveBeenCalledTimes(3);

    const absent = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? jsonResponse({ colli: {} })
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(notFound)));
    await expect(new PostNLTracker({ fetcher: absent }).fetch(barcode, {}, '1234AB'))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    // A maintenance page or an empty reply in place of the domestic answer says nothing of the parcel.
    for (const body of ['<html><h1>Example maintenance page</h1></html>', '']) {
      const down = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? new Response(body)
        : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(notFound)));
      const failure: unknown = await new PostNLTracker({ fetcher: down }).fetch(barcode, {}, '1234AB').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toMatchObject({ reason: 'portal_not_found' });
    }

    const failing = vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? new Response('', { status: 500 })
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(notFound)));
    const error = await new PostNLTracker({ fetcher: failing }).fetch(barcode, {}, '1234AB').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'UpstreamHttpError', status: 500 });
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('1234AB');
  });

  it("adds the international tracker's scans to the domestic answer for an S10 number PostNL issued", async () => {
    const item = 'LX000000005NL';
    const received = { observationDate: '2026-12-06T16:44:16+01:00', observationCode: 'B01', description: 'Shipment received by PostNL' };
    const home = reply(collo({ barcode: item, statusPhase: { index: 1, message: 'Synthetic phase' }, observations: [received],
      eta: { type: 'WholeDay', start: '2026-12-09T00:00:00+01:00' } }));
    const flown = [
      { category: 'Transit', country_code: 'NL', status: 173, datetime_local: '2026-12-06T16:37:00Z', status_description: 'Consignment received at the PostNL Acceptance Centre' },
      { category: 'Transit', country_code: 'NL', status: 2122, datetime_local: '2026-12-03T16:40:00Z', status_description: 'The freight handler collected the shipment at the airport' },
      { category: 'Pre-advised', country_code: null, status: 1233, datetime_local: '2026-11-26T17:45:00Z', status_description: 'The item is pre-advised to PostNL' },
    ];
    const now = () => new Date('2026-12-07T12:00:00Z');
    const abroad = (events: unknown[]) => ({ data: { items: [{ item, destination_code: 'SG', events }] } });
    const both = (international: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) => (domesticUrl(url) ? jsonResponse(home)
      : String(url).endsWith('/token') ? jsonResponse({ access_token: 'visitor-token' }) : international()));

    // The receipt follows scans that moved the item: PostNL taking it in from the flight, not a step back.
    const earlier = both(() => jsonResponse(abroad(flown)));
    const merged = await new PostNLTracker({ fetcher: earlier, now }).fetch(item, {}, '123456', 'SG');
    expect(merged.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['B01', 'in_transit'], ['173/transit', 'in_transit'], ['2122/transit', 'in_transit'], ['1233/pre-advised', 'registered'],
    ]);
    expect(merged).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment received by PostNL',
      expected_delivery: '2026-12-09', destination_country: 'SG' });
    expect(earlier).toHaveBeenCalledTimes(3);

    // A newer international scan leads the summary, and the estimate stays the domestic tracker's.
    const later = both(() => jsonResponse(abroad([
      { category: 'Transit', country_code: 'NL', status: 3033, datetime_local: '2026-12-06T17:45:00Z', status_description: 'The item is being processed' }, ...flown,
    ])));
    const led = await new PostNLTracker({ fetcher: later, now }).fetch(item, {}, '123456', 'SG');
    expect(led.events?.map((event) => event.provider_code)).toEqual(['3033/transit', 'B01', '173/transit', '2122/transit', '1233/pre-advised']);
    expect(led).toMatchObject({ status: 'in_transit', last_status_text: 'The item is being processed', expected_delivery: '2026-12-09' });

    // Without an international answer the domestic one stands alone.
    const refused = both(() => new Response('', { status: 500 }));
    const alone = await new PostNLTracker({ fetcher: refused, now }).fetch(item, {}, '123456', 'SG');
    expect(alone.events?.map((event) => [event.provider_code, event.stage])).toEqual([['B01', 'accepted']]);
    const unknown = both(() => jsonResponse({ data: { items: [{ item, message: 'The shipment barcode was not found.', events: [] }] } }));
    await expect(new PostNLTracker({ fetcher: unknown, now }).fetch(item, {}, '123456', 'SG')).resolves.toMatchObject({ events: [{ provider_code: 'B01' }] });

    // Another post's S10 number, which the international tracker calls incorrect, is asked of the domestic tracker alone.
    const foreign = 'CB999999987GB';
    const one = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse(reply(collo({ barcode: foreign }))));
    await new PostNLTracker({ fetcher: one }).fetch(foreign, {}, '1234AB');
    expect(one).toHaveBeenCalledOnce();
  });

  it('skips the domestic tracker without a Dutch postcode, and says which postcode it needs', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).endsWith('/token')
      ? jsonResponse({ access_token: 'visitor-token' }) : jsonResponse(notFound)));
    const tracker = new PostNLTracker({ fetcher });
    await expect(tracker.fetch(barcode)).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    await expect(tracker.fetch(barcode, {}, '10115')).rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    await expect(tracker.fetch(barcode, {}, '10115', 'NL')).rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    await expect(tracker.fetch(barcode, {}, '10/115', 'DE')).rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    // Too few digits for the country given, and no country's own layout: PostNL would answer it like an unknown parcel.
    await expect(tracker.fetch(barcode, {}, '1011', 'DE')).rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    await expect(tracker.fetch(barcode, {}, '1000', 'PT')).rejects.toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    expect(fetcher.mock.calls.some(([url]) => domesticUrl(url))).toBe(false);
  });
});
