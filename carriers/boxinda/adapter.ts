import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { BOXINDA_MAX_BYTES, CARRIER, normalizeBoxindaNumber, parseBoxinda, PROVIDER } from './parser.js';

export { boxindaText, normalizeBoxindaNumber, parseBoxinda } from './parser.js';

/** The tracking page, on the firm's TMS host, which the site's address redirects to; its form posts back to it. */
export const BOXINDA_TRACKING = 'https://b.lqserver.com:8089/tms/tracking/';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|验证码|访问被拒绝/i;
const DEFAULT_BUDGET_MS = 15_000;

export class BoxindaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One lookup as the page's form makes it: the number and an empty picture field, no session, captcha or account. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(BOXINDA_TRACKING, { method: 'POST', signal,
      body: new URLSearchParams({ ano: number, img: '' }).toString(),
      headers: { Accept: 'text/html,application/xhtml+xml', 'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://b.lqserver.com:8089', Referer: BOXINDA_TRACKING, 'User-Agent': userAgentOf(this.options.userAgent) } },
    { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: BOXINDA_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405, 429, 503] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    const body = decodeText(bytes);
    if (response.status !== 200) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status: response.status });
      throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
    }
    return parseBoxinda(body, number, Date.now());
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeBoxindaNumber(raw);
    // A read that fails to reach the host, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new BoxindaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBoxindaNumber(number))),
  };
};
