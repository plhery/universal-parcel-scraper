import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CARRIER, IKYI_MAX_BYTES, ikyiJson, normalizeIkyiNumber, parseIkyi, PROVIDER } from './parser.js';

export { normalizeIkyiNumber, parseIkyi } from './parser.js';

/** The firm's tracking page, served over plain HTTP only. */
export const IKYI_PAGE = 'http://www.i-kyi.com/wlcx.html';
/** The service that page asks, with the number as `orderNo`. */
export const IKYI_LOOKUP = 'http://www.i-kyi.com/openapi/findtrace';
// The key the tracking page sends with every lookup, the same for every visitor.
const API_KEY = 'E5E95FCD4ACB42A28DD84670276F7480'; // gitleaks:allow
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|验证码|滑块|安全威胁|Access denied|访问被拒绝/i;

/** The lookup for one number, as the tracking page builds it. */
export const ikyiLookupUrl = (number: string): string => `${IKYI_LOOKUP}?${new URLSearchParams({ orderNo: number })}`;

export class IkyiTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The number with the page's key and version headers: no session, cookie or account.
    const { response, bytes } = await fetchBounded(ikyiLookupUrl(number), { method: 'GET', signal, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', ApiKey: API_KEY, Version: '1', 'X-Requested-With': 'XMLHttpRequest',
      Referer: IKYI_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: IKYI_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 410, 429, 500, 502, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    const body = decodeText(bytes);
    if (response.status !== 200) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Kuaiyi Logistics answered with a verification page');
      // An unknown number is HTTP 200 too; a redirect or a missing route is a moved lookup.
      throw new TransportError(PROVIDER, 'Kuaiyi Logistics tracking is unavailable', { status: response.status });
    }
    return parseIkyi(ikyiJson(body), number, Date.now());
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeIkyiNumber(raw);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IkyiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
