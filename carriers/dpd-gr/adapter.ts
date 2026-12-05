import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient, type TrawlScrapeResponse } from '../../core/transport/trawl.js';
import { normalizeDpdGrNumber, parseDpdGrReply, PROVIDER } from './parser.js';

/** The least of the browser service's time in which the tracker page passes its Turnstile check and answers. */
const PAGE_MIN_MS = 10_000;

// The endpoint DPD Greece's MyDPD tracker reads a shipment from, the path DPD Romania's MyDPD serves. Every
// lookup carries the token of the page's Turnstile check, so only the page itself is asked.
export const DPD_GR_ENDPOINT = 'https://mydpd.dpd.gr/rest/public/track';

/** MyDPD's public tracker for the waybill, in English. */
export const dpdGrTrackingUrl = (raw: string): string =>
  `https://mydpd.dpd.gr/pub/tracking/${normalizeDpdGrNumber(raw)}?language=en`;

/** The request that page sends once its Turnstile check passes. */
export const dpdGrPageRequest = (raw: string): string =>
  `${DPD_GR_ENDPOINT}?id=${normalizeDpdGrNumber(raw)}&language=en&mobile=N`;

/** The tracker page's own reply for the whole waybill, read as the endpoint's. */
export function parseDpdGrPage(page: TrawlScrapeResponse, number: string): CarrierResult {
  if (![2, 3].includes(page.tier) || page.statusCode !== 200) throw new TransportError(PROVIDER, 'The browser service did not load MyDPD\'s tracker');
  const captures = page.capturedResponses.filter((capture) => capture.url === dpdGrPageRequest(number));
  if (!captures.length) throw new ChallengeError(PROVIDER, 'MyDPD\'s tracker sent no tracking request; its Turnstile check did not pass');
  if (captures.length > 10) throw new SchemaError(PROVIDER, 'DPD Greece returned too many tracking responses');
  const capture = captures[captures.length - 1]!;
  if (capture.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(capture.headers['retry-after'], { dates: false }));
  if ([401, 403, 406].includes(capture.status)) throw new ChallengeError(PROVIDER, 'DPD Greece refused its Turnstile check', { status: capture.status });
  if (capture.status !== 200 && capture.status !== 404) throw new UpstreamHttpError(PROVIDER, capture.status);
  if (capture.error || capture.truncated || capture.base64Encoded || capture.body === null) {
    throw new TransportError(PROVIDER, 'DPD Greece returned an incomplete tracking response');
  }
  return parseDpdGrReply(capture.status, capture.body, number);
}

export class DpdGrTracker {
  constructor(private readonly options: { recorder?: StepRecorder; trawl?: TrawlClient | null } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}) {
    const number = normalizeDpdGrNumber(raw);
    const trawl = this.options.trawl ?? null;
    if (!trawl) throw new ChallengeError(PROVIDER, 'DPD Greece\'s tracker needs the browser service');
    return runSteps({ carrier: 'dpd-gr', budgetMs: context.budgetMs ?? 60_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'trawl', run: async ({ signal, remainingMs }) => {
      const timeoutMs = Math.floor(Math.min(45_000, remainingMs - TRAWL_TRANSPORT_ALLOWANCE_MS));
      // The page passes its Turnstile check before it asks for the waybill: with less of the service's time it ends
      // without the reply, so the read is not started and the lookup fails as its budget.
      if (timeoutMs < PAGE_MIN_MS) throw new BudgetExceededError(PROVIDER, remainingMs);
      // The page gets its own Turnstile token and asks for the waybill in its route; the token stays in the browser.
      const page = await trawl.scrape({ url: dpdGrTrackingUrl(number), skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        captureResponses: [DPD_GR_ENDPOINT], settleTimeout: Math.min(timeoutMs, 20_000),
      }, { provider: 'TRAWL while fetching DPD Greece', timeoutMs, signal, maxBytes: 6_000_000, requireSolved: false });
      signal.throwIfAborted();
      return parseDpdGrPage(page, number);
    } }]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new DpdGrTracker({ recorder: environment.recorder, trawl: environment.trawl });
  // No recognition: detection offers DPD Greece no number, since its waybills share the Speedy group's format.
  return { id: 'dpd-gr', recordsSteps: true, steps: ['trawl'], track: (input, context) => tracker.fetch(input.number, context) };
};
