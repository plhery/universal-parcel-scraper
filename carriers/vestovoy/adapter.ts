import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeVestovoyCode, parseVestovoyReply, PROVIDER, VESTOVOY_MAX_BYTES } from './parser.js';

const ORIGIN = 'https://nextgen2.postsrvs.ru';
/** The PostService form Vestovoy's tracking page embeds; opening it starts the session the lookup belongs to. */
export const FORM = `${ORIGIN}/lk2/5/tracking/cipher`;
export const LOOKUP = `${ORIGIN}/lk2/tracking/cipher/get`;
const FORM_BYTES = 256 * 1024;
const MOVED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410];
// The session cookies the form sets.
const COOKIE = /^(?:laravel_session|PHPSESSID|XSRF-TOKEN)=[^\s;,]{1,1024}/;

/** The same failure without the request details fetchBounded attaches: they hold the session cookie. */
function withoutSession(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The form's session, then the code alone, posted as the form posts it. */
  private async read(code: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const userAgent = userAgentOf(this.options.userAgent);
    try {
      const form = await fetchBounded(FORM, { method: 'GET', signal, headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgent } },
        { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: FORM_BYTES, timeoutMs: left(), redirect: 'manual', allowHttpStatuses: [...MOVED, 429] });
      if (form.response.status === 429) throw new RateLimitedError(PROVIDER);
      if (form.response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking form is unavailable`, { status: form.response.status });
      const cookie = form.response.headers.getSetCookie().map((header) => COOKIE.exec(header)?.[0]).filter(Boolean).join('; ');
      signal.throwIfAborted();
      const { response, bytes } = await fetchBounded(LOOKUP, {
        method: 'POST',
        signal,
        headers: { Accept: '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
          Origin: ORIGIN, Referer: FORM, 'User-Agent': userAgent, ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify({ cypher: code }),
      }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: VESTOVOY_MAX_BYTES, timeoutMs: left(), redirect: 'manual',
        allowHttpStatuses: [...MOVED, 419, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      // The route answers every code, an unknown one with `success` false; a redirect, a refusal or a missing route is a moved service.
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return parseVestovoyReply(decodeText(bytes, 'utf-8'), code);
    } catch (error) {
      throw withoutSession(error);
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const code = normalizeVestovoyCode(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'vestovoy', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(code, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(code, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'vestovoy', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeVestovoyCode(number))),
  };
};
