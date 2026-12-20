import type { AdapterEnvironment, AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { readAmazonShareUrl } from '../../core/catalog/urls.js';
import { ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, SchemaError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { paused } from '../../core/runner/pause.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { trawlPrivateScrape } from '../../core/transport/trawlPrivate.js';
import { MAX_BYTES, parseAmazonOrder, PROVIDER } from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
// Amazon's robot check, its "Sorry" page that answers plain requests from a server's address with HTTP 503, and the AWS
// WAF challenge its sign-in pages answer with.
const CAPTCHA = /\/errors\/validateCaptcha|opfcaptcha|api-services-support@amazon\.com|awsWafCookieDomainList|\.awswaf\.com\//i;
// Amazon's robot check answers a run of requests from one address, then lets them through again.
export const RECHECK_PAUSE_MS = 10_000;
// Amazon's tracking page answers some requests with HTTP 503 and no robot check, and the same request a moment later with
// the page: it is asked once more after a short pause.
export const UNAVAILABLE_PAUSE_MS = 2_000;
// The least time the request asked again after the pause still needs.
const RECHECK_FETCH_MS = 3_000;
// The browser opens the page in about 4 seconds.
const BROWSER_MS = 30_000;
const SHARE_PATH = '/progress-tracker/package/share/';

// The share token is the parcel's only key: no error may carry the address.
const unavailable = (error: unknown) => error instanceof UpstreamHttpError && error.status === 503;

function withoutCapability(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(PROVIDER, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(PROVIDER, new Error('Amazon tracking link request failed'));
  return error;
}

/** What Amazon answered for the link, over a plain request or in the browser. */
function answer(status: number, html: string, token: string, store: string): CarrierResult {
  if (CAPTCHA.test(html.slice(0, 200_000))) throw new ChallengeError(PROVIDER, 'Amazon asked for a captcha');
  if (status === 403) throw new ChallengeError(PROVIDER, 'Amazon refused the tracking page');
  if (status === 404) throw new IndeterminateError(PROVIDER, 'Amazon could not find the tracking page');
  if (status === 503) throw new UpstreamHttpError(PROVIDER, 503);
  if (!/progress-tracker/i.test(html)) throw new SchemaError(PROVIDER, 'Amazon returned a page other than its tracker');
  return parseAmazonOrder(html, token, store);
}

export class AmazonOrderTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  fetch(number: string, trackingUrl: string, context: TrackingContext = {}): Promise<CarrierResult> {
    let link;
    try { link = readAmazonShareUrl(trackingUrl, number); }
    catch (error) { throw new InvalidInputError(PROVIDER, error instanceof Error ? error.message : 'Paste the complete Amazon tracking link'); }
    const { store, token, url } = link;
    const attempt = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      let fetched;
      try {
        fetched = await fetchBounded(url, { signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.environment.userAgent) } },
          { provider: PROVIDER, timeoutMs, maxBytes: MAX_BYTES, fetcher: this.environment.fetcher, redirect: 'manual',
            allowHttpStatuses: [...REDIRECTS, 403, 404, 503] });
      } catch (error) { throw withoutCapability(error); }
      const { bytes, response } = fetched;
      if (REDIRECTS.includes(response.status)) {
        const location = response.headers.get('location') ?? '';
        if (CAPTCHA.test(location)) throw new ChallengeError(PROVIDER, 'Amazon asked for a captcha');
        // An unknown or expired token is sent to the order history and its sign-in.
        throw new IndeterminateError(PROVIDER, 'Amazon did not open the tracking link', { reason: 'session_rejected' });
      }
      return answer(response.status, decodeText(bytes), token, store);
    };
    // Amazon lets the browser service's browser through where it answers plain requests from the same address with its
    // robot check. The browser follows a redirect itself: a page that ends anywhere but the shared one is the sign-in an
    // unknown or expired token is sent to, or the robot check.
    const trawl = this.environment.trawl;
    const browse = async (signal: AbortSignal, remainingMs: number, previousError: unknown): Promise<CarrierResult> => {
      const timeoutMs = Math.floor(Math.min(BROWSER_MS, remainingMs - TRAWL_TRANSPORT_ALLOWANCE_MS));
      if (!trawl || timeoutMs < 5_000) throw previousError;
      const page = await trawlPrivateScrape(trawl, { url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs },
        { provider: 'TRAWL while fetching Amazon', timeoutMs, signal, fetcher: this.environment.fetcher, maxBytes: 3 * MAX_BYTES,
          requireSolved: false, allowHttpStatuses: [403, 404, 503] });
      signal.throwIfAborted();
      const landed = typeof page.raw.effectiveUrl === 'string' ? page.raw.effectiveUrl : page.url;
      if (CAPTCHA.test(landed)) throw new ChallengeError(PROVIDER, 'Amazon asked for a captcha');
      let path = '';
      try { path = new URL(landed).pathname; } catch { /* no address: not the shared page */ }
      if (path !== SHARE_PATH) throw new IndeterminateError(PROVIDER, 'Amazon did not open the tracking link', { reason: 'session_rejected' });
      return answer(page.statusCode, page.html, token, store);
    };
    return runSteps({ carrier: 'amazon-order', budgetMs: context.budgetMs ?? 45_000, signal: context.signal, recorder: this.environment.recorder }, [
      { id: 'direct', run: ({ signal, remainingMs }) => attempt(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => attempt(signal, remainingMs)),
      { id: 'browser', enabled: trawl !== null, recovers: error => error instanceof ChallengeError,
        run: ({ signal, remainingMs, previousError }) => browse(signal, remainingMs, previousError) },
      { id: 'recheck', recovers: error => error instanceof ChallengeError || unavailable(error),
        run: async ({ signal, remainingMs, previousError }) => {
          const pauseMs = unavailable(previousError) ? UNAVAILABLE_PAUSE_MS : RECHECK_PAUSE_MS;
          // A pause the lookup's end cuts short leaves the robot check or the 503 as the answer.
          if (pauseMs + RECHECK_FETCH_MS > remainingMs || !await paused(pauseMs, signal)) throw previousError;
          return attempt(signal, remainingMs - pauseMs);
        } },
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new AmazonOrderTracker(environment);
  return { id: 'amazon-order', recordsSteps: true, steps: ['direct', 'retry', 'browser', 'recheck'], track: (input, context) => {
    if (!input.trackingUrl) throw new InputRequiredError(PROVIDER, 'trackingUrl', 'Amazon orders are tracked from the link of Amazon’s Share tracking button');
    return tracker.fetch(input.number, input.trackingUrl, context);
  } };
};
