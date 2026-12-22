import { accepted, recognizeFromBrowserLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, carrierErrorKind, ChallengeError, RateLimitedError, TransportError, UpstreamHttpError, UpstreamNetworkError, type CarrierError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS, type TrawlClient } from '../../core/transport/trawl.js';
import { isRecord } from '../../core/types.js';
import { EMIRATES_POST_MAX_BYTES, emiratesPostUrl, normalizeEmiratesPostNumber, parseEmiratesPost, PROVIDER } from './parser.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';

const SERVICE_MS = 30_000;
// The page answers in a second or two where its firewall lets a visitor in.
const DIRECT_MS = 10_000;

function browserFailure(error: unknown): CarrierError | null {
  if (!(error instanceof UpstreamHttpError) || error.status !== 500) return null;
  let body: unknown;
  try { body = JSON.parse(error.diagnostics?.body_excerpt ?? ''); } catch { return null; }
  if (!isRecord(body) || body.error !== 'Max tier reached without success' || !Array.isArray(body.timings)) return null;
  const last: unknown = body.timings.at(-1);
  if (!isRecord(last) || (last.tier !== 2 && last.tier !== 3)) return null;
  if (last.statusCode === 429) {
    const headers = isRecord(last.responseHeaders) ? last.responseHeaders : {};
    return new RateLimitedError(PROVIDER, retryAfterMs(headers['retry-after'], { dates: false, maxDigits: 6 }));
  }
  return last.status === 'blocked' ? new ChallengeError(PROVIDER, 'Emirates Post did not pass its browser verification',
    { ...(typeof last.statusCode === 'number' ? { status: last.statusCode } : {}) }) : null;
}

export class EmiratesPostTracker {
  constructor(private readonly options: { trawl?: TrawlClient | null; fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeEmiratesPostNumber(raw);
    const budgetMs = context.budgetMs ?? DIRECT_MS + (this.options.trawl ? SERVICE_MS + TRAWL_TRANSPORT_ALLOWANCE_MS : 0);
    return runSteps({ carrier: 'emirates-post', budgetMs, signal: context.signal, recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: async ({ signal, remainingMs }) => {
        // Outside the UAE the firewall answers HTTP 403, a challenge, which leaves the lookup to the browser.
        const { bytes } = await fetchBounded(emiratesPostUrl(number), { method: 'GET', signal, headers: {
          Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent),
        } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(Math.min(DIRECT_MS, remainingMs))), maxBytes: EMIRATES_POST_MAX_BYTES,
          redirect: 'manual', fetcher: this.options.fetcher });
        return parseEmiratesPost(decodeText(bytes), number);
      } },
      // Only a refused or failed request: an answer without a history would be the same in the browser.
      { id: 'trawl', enabled: Boolean(this.options.trawl), recovers: error => ['challenge', 'transport'].includes(carrierErrorKind(error) ?? ''), run: async ({ signal, remainingMs }) => {
        const trawl = this.options.trawl!;
        const timeoutMs = Math.floor(Math.min(SERVICE_MS, remainingMs - 2000));
        if (timeoutMs < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        try {
          // The page's search form carries a reCAPTCHA. The history is already in the page, and the browser
          // cannot pass that widget, so trying it would only hold the reply back.
          const page = await trawl.scrape({ url: emiratesPostUrl(number), skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
            solveEmbeddedCaptchas: false },
            { provider: `TRAWL while fetching ${PROVIDER}`, timeoutMs, signal, fetcher: this.options.fetcher,
              maxBytes: 4 * EMIRATES_POST_MAX_BYTES });
          signal.throwIfAborted();
          return parseEmiratesPost(page.html, number);
        } catch (error) {
          const failure = browserFailure(error);
          if (failure) throw failure;
          // The browser response can contain party details, cookies and clearance.
          if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) {
            throw new TransportError(PROVIDER, 'The browser tracking service is unavailable', { status: error.status });
          }
          if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
          if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
          throw error;
        }
      } },
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new EmiratesPostTracker({ trawl: environment.trawl, fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: 'emirates-post', recordsSteps: true, steps: ['direct', 'trawl'], track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => accepted(() => normalizeEmiratesPostNumber(number))
      ? recognizeFromBrowserLookup(() => tracker.fetch(number, context)) : Promise.resolve({ known: false, lastActivityAt: null }) };
};
