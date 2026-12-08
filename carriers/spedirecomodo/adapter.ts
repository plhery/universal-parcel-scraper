import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  normalizeSpedireComodoNumber, parseSpedireComodo, parseSpedireComodoForm, PROVIDER, SPEDIRECOMODO_MAX_BYTES, SPEDIRECOMODO_ORIGIN,
  SPEDIRECOMODO_PAGE, SPEDIRECOMODO_TRACKING,
} from './parser.js';

export { SPEDIRECOMODO_PAGE, SPEDIRECOMODO_TRACKING } from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const ANTIFORGERY_COOKIE = /^__RequestVerificationToken(?:_[A-Za-z0-9_-]{1,40})?$/;
const COOKIE_VALUE = /^[^\s;,]{1,1024}$/;
// What the site answers, with HTTP 403, a token it does not accept.
const TOKEN_REFUSED = /"ErrorCode"\s*:\s*403\b[^}]*security token/i;

/** The anti-forgery cookie the tracking page sets, which its form's token is bound to. */
function sessionCookie(response: Response): string {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';', 1)[0] ?? '';
    const separator = pair.indexOf('=');
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (separator > 0 && ANTIFORGERY_COOKIE.test(name) && COOKIE_VALUE.test(value)) return `${name}=${value}`;
  }
  throw new IndeterminateError(PROVIDER, `${PROVIDER} did not open an anonymous session`);
}

/** A status that is not a page: a rate limit, a refusal or a move. */
function refused(status: number): never {
  if (status === 429) throw new RateLimitedError(PROVIDER);
  if (status === 401 || status === 403) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status });
  throw new TransportError(PROVIDER, `${PROVIDER} tracking moved`, { status });
}

export class SpedireComodoTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeSpedireComodoNumber(raw);
    // An attempt that fails to reach the site, or hangs, gets one more in a new session: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'spedirecomodo', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.attempt(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.attempt(number, signal, remainingMs)),
    ]);
  }

  /** One lookup as the tracking page makes it: the page gives the form's token, and its script posts the number with it. */
  private async attempt(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    // A request left without time fails as a timeout, which the retry can recover.
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const headers = { 'User-Agent': userAgentOf(this.options.userAgent), 'Accept-Language': 'it' };
    const options = { provider: PROVIDER, maxBytes: SPEDIRECOMODO_MAX_BYTES, redirect: 'manual' as const, fetcher: this.options.fetcher };

    const page = await fetchBounded(SPEDIRECOMODO_PAGE, { signal, headers: { ...headers, Accept: 'text/html,application/xhtml+xml' } },
      { ...options, timeoutMs: left(), allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 410, 429] });
    if (page.response.status !== 200) refused(page.response.status);
    const token = parseSpedireComodoForm(decodeText(page.bytes));
    const cookie = sessionCookie(page.response);
    signal.throwIfAborted();

    const lookup = await fetchBounded(SPEDIRECOMODO_TRACKING, { method: 'POST', signal, headers: { ...headers, Cookie: cookie,
      Accept: 'text/html, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
      Origin: SPEDIRECOMODO_ORIGIN, Referer: SPEDIRECOMODO_PAGE },
    body: new URLSearchParams({ TrackingNumber: number, FromDate: '', AtDate: '', ConfirmPrintLdv: 'false', ConfirmPrintAllLdv: 'false',
      __RequestVerificationToken: token }).toString() }, { ...options, timeoutMs: left(), allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 410, 429] });
    const body = decodeText(lookup.bytes);
    // A token the site does not accept says nothing about the number.
    if (lookup.response.status === 403 && TOKEN_REFUSED.test(body)) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the tracking page's token`);
    }
    if (lookup.response.status !== 200) refused(lookup.response.status);
    return parseSpedireComodo(body, number);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SpedireComodoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'spedirecomodo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
