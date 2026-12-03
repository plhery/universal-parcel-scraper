import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ATC_EXPRESS_MAX_BYTES, isAtcExpressNotFound, normalizeAtcExpressNumber, parseAtcExpressReply, PROVIDER } from './parser.js';

/** ATC Express's search page and the lookup it makes, over HTTPS. */
export const pageUrl = (number: string) => `https://atc.express/search/${encodeURIComponent(number)}`;
export const lookupUrl = (number: string) => `https://atc.express/api/tracking/find/${encodeURIComponent(number)}`;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The order for the number, as the search page asks for it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(lookupUrl(number), {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'Current-Language': 'ru',
        Referer: pageUrl(number), 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ATC_EXPRESS_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    // An unknown number is HTTP 404 with the tracker's own NOT_FOUND reply; a 404 without it is a missing route.
    if (response.status === 404 && isAtcExpressNotFound(body)) throw new NotFoundError(PROVIDER);
    // The page shows the tracker's message for a refused order; a login wall, a redirect or a missing route is a moved service.
    if (response.status === 403) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: response.status });
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseAtcExpressReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAtcExpressNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'atc-express', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'atc-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAtcExpressNumber(number))),
  };
};
