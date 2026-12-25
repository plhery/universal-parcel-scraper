import { accepted, recognizeFromBrowserLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlScrapeResponse } from '../../core/transport/trawl.js';
import { isRecord } from '../../core/types.js';
import { CARRIER, normalizeJtMyNumber, parseJtMy, PROVIDER } from './parser.js';

/** The tracker's page for one waybill, which it looks up as it opens. */
export const jtMyPageUrl = (number: string): string => `https://www.jtexpress.my/tracking/${number}`;
/** The lookup the page sends once its puzzle is solved; it answers with a piece of the page. */
export const JT_MY_LOOKUP = 'https://www.jtexpress.my/track';
const MAX_BYTES = 1_000_000;
// The helper gives up before any drag when it can't place the gap in any picture it was shown. A new
// browser context starts over, and a solved lookup takes about 15 seconds.
const ABSTAINED = 'jt-my-ambiguous_image';
const RETRY_MIN_MS = 25_000;
const REFUSED = new Set([401, 403, 419, 422, 428]);

function lastReason(page: TrawlScrapeResponse): string {
  const timing: unknown = Array.isArray(page.raw.timings) ? page.raw.timings.at(-1) : undefined;
  return isRecord(timing) && typeof timing.reason === 'string' ? timing.reason : '';
}

export class JAndTMyTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJtMyNumber(raw);
    return runSteps({ carrier: CARRIER, recorder: this.environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? 60_000 + TRAWL_TRANSPORT_ALLOWANCE_MS }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs) },
    ]);
  }

  // The site looks a waybill up only with the ticket of a solved Tencent puzzle, so the page itself does
  // it and the browser service hands back that lookup's reply.
  private async browser(number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const trawl = this.environment.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, `${PROVIDER} needs the browser tracking service`);
    const url = jtMyPageUrl(number), started = Date.now();
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const budget = () => Math.floor(Math.min(60_000, remainingMs - (Date.now() - started) - allowance));
    const scrape = (timeoutMs: number) => trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
      captureResponses: [JT_MY_LOOKUP], settleTimeout: timeoutMs }, { provider: PROVIDER, timeoutMs, signal,
      fetcher: this.environment.fetcher, maxBytes: 4 * MAX_BYTES, requireSolved: false, captureWindow: 'last' });
    if (budget() < 10_000) throw new BudgetExceededError(PROVIDER, remainingMs);
    try {
      let page = await scrape(budget());
      signal.throwIfAborted();
      if (!page.capturedResponses.length && lastReason(page) === ABSTAINED && budget() >= RETRY_MIN_MS) {
        page = await scrape(budget());
        signal.throwIfAborted();
      }
      return this.read(page, url, number);
    } catch (error) {
      // The outer browser-service request can contain the input or session state.
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }

  private read(page: TrawlScrapeResponse, url: string, number: string): CarrierResult {
    if (page.url !== url) throw new SchemaError(PROVIDER, `${PROVIDER} left its tracking page`);
    const replies = page.capturedResponses.filter((row) => row.url === JT_MY_LOOKUP);
    if (replies.length > 2) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many tracking replies`);
    if (replies.some((row) => row.trackingNumberSubmitted !== number)) throw new SchemaError(PROVIDER, `${PROVIDER} did not bind the whole tracking request`);
    const row = replies.at(-1);
    if (row) {
      const retryAfter = retryAfterMs(Object.entries(row.headers).find(([name]) => name.toLowerCase() === 'retry-after')?.[1]);
      // 422 refuses the puzzle's ticket, 419 the page's session.
      if (REFUSED.has(row.status) || row.error === 'challenge-html') throw new ChallengeError(PROVIDER, `${PROVIDER} refused browser verification`, { status: row.status });
      if (row.status === 429) throw new RateLimitedError(PROVIDER, retryAfter);
      if (row.status !== 200) throw new UpstreamHttpError(PROVIDER, row.status, retryAfter);
      if (row.error || row.truncated || row.base64Encoded || typeof row.body !== 'string'
        || new TextEncoder().encode(row.body).byteLength > MAX_BYTES) throw new TransportError(PROVIDER, `${PROVIDER} returned incomplete tracking data`);
      return parseJtMy(row.body, number);
    }
    if (REFUSED.has(page.statusCode)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its tracking page`, { status: page.statusCode });
    if (page.statusCode === 429) throw new RateLimitedError(PROVIDER);
    if (page.statusCode >= 400) throw new UpstreamHttpError(PROVIDER, page.statusCode);
    const reason = lastReason(page);
    if (reason === 'jt-my-runtime' || reason === 'jt-my-capture_missing') throw new TransportError(PROVIDER, `${PROVIDER} could not capture its tracking reply`);
    throw new ChallengeError(PROVIDER, `${PROVIDER} did not finish browser verification`, {
      reason: reason === ABSTAINED ? 'ambiguous_image' : 'verification_unfinished' });
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JAndTMyTracker(environment);
  return { id: CARRIER, steps: ['trawl'], recordsSteps: true, track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => accepted(() => normalizeJtMyNumber(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
