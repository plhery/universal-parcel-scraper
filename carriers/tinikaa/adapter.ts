import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { normalizeTinikaaNumber, parseTinikaaStream, PROVIDER, TINIKAA_MAX_BYTES } from './parser.js';

/** The tracking page for one reference, and the address of its loader data. */
export const pageUrl = (reference: string): string => `https://tinikaa.com/track/${encodeURIComponent(reference)}`;
export const lookupUrl = (reference: string): string => `${pageUrl(reference)}.data`;
const STATUSES = [202, 204, 301, 302, 303, 307, 308, 403, 404, 410, 429, 500, 502, 503, 504];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|captcha/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const reference = normalizeTinikaaNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(lookupUrl(reference), {
        signal, headers: { Accept: '*/*', Referer: pageUrl(reference), 'User-Agent': userAgent },
      }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: TINIKAA_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: STATUSES });
      signal.throwIfAborted();
      const text = decodeText(bytes, 'utf-8');
      if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
      if (response.status === 403 || response.headers.get('cf-mitigated') === 'challenge' || CHALLENGE.test(text.slice(0, 64_000))) {
        throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`, { status: response.status });
      }
      // The route answers a reference it does not hold with 404 and its own outcome; a 404 without the route's
      // stream, a redirect or a server error is a tracker out of reach.
      const stream = response.headers.get('x-remix-response') === 'yes' || /^\[\{"_\d/.test(text);
      if ((response.status !== 200 && response.status !== 404) || !stream) {
        if (response.status === 200) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page that is not its tracking data`);
        throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status: response.status });
      }
      return parseTinikaaStream(text, reference);
    };

    return runSteps({ carrier: 'tinikaa', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      // A lookup that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tinikaa', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
