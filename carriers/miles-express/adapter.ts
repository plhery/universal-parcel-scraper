import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import {
  ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError,
} from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  MILES_MAX_BYTES, MILES_PAGE_MAX_BYTES, normalizeMilesNumber, parseMilesReply, PROVIDER, readMilesToken,
} from './parser.js';

export const ORIGIN = 'https://booking.milesxp.com';
export const PAGE = `${ORIGIN}/tracking`;
export const LOOKUP = `${ORIGIN}/ajax/tracking/searchTrackings`;
const REDIRECTS = [301, 302, 303, 307, 308];
// Laravel's cookies: the session the form token belongs to, and its copy of the token.
const SESSION_COOKIES = /^(?:miles_booking_system_session|XSRF-TOKEN)=[^\s;,]{1,2048}/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required!/i;

/**
 * The same failure without the request and response details fetchBounded attaches: they hold
 * the session cookie and the form token.
 */
function withoutSession(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

/** A refusal the tracker gives before any lookup: a rate limit, a browser check or another HTTP answer. */
function refused(status: number, body: string, what: string): never {
  if (status === 429) throw new RateLimitedError(PROVIDER);
  if (status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
  throw new TransportError(PROVIDER, `${PROVIDER} ${what} is unavailable`, { status });
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The tracking page's own lookup: the page opens a session, then its form is posted with the page's token. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const request = (url: string, init: RequestInit, maxBytes: number) => fetchBounded(url, { ...init, signal, headers: {
      'User-Agent': userAgentOf(this.options.userAgent), 'Accept-Language': 'en-GB,en;q=0.9', ...init.headers as Record<string, string> } },
    { provider: PROVIDER, timeoutMs: left(), maxBytes, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 400, 403, 404, 405, 410, 419, 422, 429, 500, 502, 503] });
    try {
      const page = await request(`${PAGE}?${new URLSearchParams({ tracking_no: number }).toString()}`,
        { method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml' } }, MILES_PAGE_MAX_BYTES);
      const html = decodeText(page.bytes);
      if (page.response.status !== 200) refused(page.response.status, html, 'tracking page');
      const token = readMilesToken(html);
      if (!token) throw new SchemaError(PROVIDER, `${PROVIDER} tracking page has no form token`);
      const cookies = page.response.headers.getSetCookie().map((cookie) => SESSION_COOKIES.exec(cookie)?.[0]).filter(Boolean);
      if (!cookies.some((cookie) => cookie!.startsWith('miles_booking_system_session='))) {
        throw new IndeterminateError(PROVIDER, `${PROVIDER} did not open a tracking session`, { reason: 'session_rejected' });
      }
      signal.throwIfAborted();
      const lookup = await request(LOOKUP, { method: 'POST', headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Cookie: cookies.join('; '), Origin: ORIGIN, Referer: PAGE,
      }, body: new URLSearchParams({ _token: token, tracking_ids: number, redirect: '' }).toString() }, MILES_MAX_BYTES);
      const body = decodeText(lookup.bytes, 'utf-8');
      const { status } = lookup.response;
      // Laravel's "Page Expired" or "CSRF token mismatch": the token did not match the session.
      if (status === 419) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not accept the tracking session`, { reason: 'session_rejected' });
      // The lookup answers every number with HTTP 200 and JSON; a redirect, a page or another status is a moved tracker.
      if (status !== 200 || !(lookup.response.headers.get('content-type') ?? '').includes('json')) refused(status, body, 'tracking lookup');
      return parseMilesReply(body, number);
    } catch (error) {
      throw withoutSession(error);
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMilesNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'miles-express', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'miles-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeMilesNumber(number))),
  };
};
