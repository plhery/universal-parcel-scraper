import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { CARRIER, normalizeSzxpwlNumber, parseSzxpwl, PROVIDER, SZXPWL_MAX_BYTES, szxpwlJson } from './parser.js';

export { normalizeSzxpwlNumber, parseSzxpwl, szxpwlWording } from './parser.js';

/** The firm's tracking page. */
export const SZXPWL_PAGE = 'https://www.szxpwl.com/track.html';
/** The service that page posts the number to, as `the_no`. */
export const SZXPWL_LOOKUP = 'https://www.szxpwl.com/ajax_api.php?action=track';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|验证码|滑块|安全威胁|Access denied|访问被拒绝/i;
const DEFAULT_BUDGET_MS = 15_000;

export class SzxpwlTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The form field alone: no session, cookie or account.
    const { response, bytes } = await fetchBounded(SZXPWL_LOOKUP, { method: 'POST', signal, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: SZXPWL_PAGE, 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: new URLSearchParams({ the_no: number }).toString() }, { provider: PROVIDER, fetcher: this.options.fetcher,
      maxBytes: SZXPWL_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, 403, 404, 410, 429, 500, 502, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    const body = decodeText(bytes);
    if (response.status !== 200) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Xingpeng Logistics answered with a verification page');
      // An unknown number is HTTP 200 too; a redirect or a missing route is a moved lookup.
      throw new TransportError(PROVIDER, 'Xingpeng Logistics tracking is unavailable', { status: response.status });
    }
    return parseSzxpwl(szxpwlJson(body), number, Date.now());
  }

  fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSzxpwlNumber(raw);
    // A read that fails to reach the service, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SzxpwlTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
