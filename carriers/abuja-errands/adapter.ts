import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { ABUJA_ERRANDS_MAX_BYTES, isAbujaErrandsNotFound, normalizeAbujaErrandsNumber, parseAbujaErrandsReply, PROVIDER } from './parser.js';

/** The home page, whose tracking form asks the lookup below. */
export const PAGE = 'https://abujaerrands.com/';
export const lookupUrl = (number: string): string => `https://abujaerrands.com/api/v1/tracking/${encodeURIComponent(number)}`;
const STATUSES = [301, 302, 303, 307, 308, 403, 404, 410, 429, 500, 502, 503, 504];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|captcha/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAbujaErrandsNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(lookupUrl(number), {
        signal, headers: { Accept: 'application/json', Referer: PAGE, 'User-Agent': userAgent },
      }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ABUJA_ERRANDS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      const text = decodeText(bytes, 'utf-8');
      if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
      if (response.status === 403 || response.headers.get('cf-mitigated') === 'challenge' || CHALLENGE.test(text.slice(0, 64_000))) {
        throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`, { status: response.status });
      }
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = undefined; }
      // A number the tracker does not hold gets 404 with its own message; any other 404 is a moved route.
      if (response.status === 404) {
        if (isAbujaErrandsNotFound(body)) return parseAbujaErrandsReply(body, number);
        throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: 404 });
      }
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      if (body === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
      return parseAbujaErrandsReply(body, number);
    };

    return runSteps({ carrier: 'abuja-errands', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'abuja-errands', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
