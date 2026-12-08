import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import {
  GLOBAL_BUSINESS_MAX_BYTES, GLOBAL_BUSINESS_ORIGIN, GLOBAL_BUSINESS_TRACKING, globalBusinessRequest, normalizeGlobalBusinessNumber,
  parseGlobalBusinessForm, parseGlobalBusinessReply, PROVIDER,
} from './parser.js';

export {
  GLOBAL_BUSINESS_TRACKING, globalBusinessRequest, normalizeGlobalBusinessNumber, parseGlobalBusinessForm, parseGlobalBusinessReply,
} from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];

/** A status that is not the page: a rate limit, a refusal or a move. */
function refused(response: Response): never {
  if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
  if (response.status === 401 || response.status === 403) {
    throw new ChallengeError(PROVIDER, `${PROVIDER} refused the lookup`, { status: response.status });
  }
  throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status: response.status });
}

export class GlobalBusinessTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeGlobalBusinessNumber(raw);
    // An attempt that fails to reach the tracker, or hangs, gets one more with a new page: the first gets half of the
    // budget, so the retry fits in the rest.
    return runSteps({ carrier: 'global-business-tw', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.attempt(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.attempt(number, signal, remainingMs)),
    ]);
  }

  /** One lookup as the page makes it: the page gives its view state, and its form posts the number back with it. */
  private async attempt(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    // A request left without time fails as a timeout, which the retry can recover.
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const headers = { 'User-Agent': userAgentOf(this.options.userAgent), Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'zh-TW' };
    const options = { provider: PROVIDER, maxBytes: GLOBAL_BUSINESS_MAX_BYTES, redirect: 'manual' as const, fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 410, 429] };

    const page = await fetchBounded(GLOBAL_BUSINESS_TRACKING, { signal, headers }, { ...options, timeoutMs: left() });
    if (page.response.status !== 200) refused(page.response);
    const form = parseGlobalBusinessForm(decodeText(page.bytes));
    signal.throwIfAborted();

    const lookup = await fetchBounded(GLOBAL_BUSINESS_TRACKING, { method: 'POST', signal, headers: { ...headers,
      'Content-Type': 'application/x-www-form-urlencoded', Origin: GLOBAL_BUSINESS_ORIGIN, Referer: GLOBAL_BUSINESS_TRACKING },
    body: globalBusinessRequest(form, number) }, { ...options, timeoutMs: left() });
    if (lookup.response.status !== 200) refused(lookup.response);
    return parseGlobalBusinessReply(decodeText(lookup.bytes), number);
  }
}

/** No recognition: the firm's numbers are bare digits, a shape many carriers share. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new GlobalBusinessTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'global-business-tw', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
