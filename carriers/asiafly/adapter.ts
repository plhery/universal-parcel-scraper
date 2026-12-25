import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { ASIAFLY_MAX_BYTES, CARRIER, normalizeAsiaflyNumber, parseAsiafly, PROVIDER } from './parser.js';

/** The order search's page. */
export const ASIAFLY_PAGE = 'https://www.asiaflyexp.com/order-search.html';
/** The endpoint that page posts the numbers to. */
export const ASIAFLY_LOOKUP = 'https://www.asiaflyexp.com/openapi.php?act=getOrderInfoBySn';
const STATUSES = [301, 302, 303, 307, 308, 403, 404, 410, 429];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenge-platform|<title>\s*(?:Just a moment|Attention Required|Access denied)/i;

export class AsiaflyTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(ASIAFLY_LOOKUP, { method: 'POST', signal, headers: {
      Accept: 'application/json, text/javascript, */*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: ASIAFLY_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: new URLSearchParams({ nos: number }).toString() }, { provider: PROVIDER, fetcher: this.options.fetcher,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: ASIAFLY_MAX_BYTES, redirect: 'manual', allowHttpStatuses: STATUSES });
    signal.throwIfAborted();
    const text = decodeText(bytes);
    if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
    if (response.status === 403 || CHALLENGE.test(text.slice(0, 64_000))) {
      throw new ChallengeError(PROVIDER, 'Asiafly answered with a browser check', { status: response.status });
    }
    // A number the search does not hold gets HTTP 200 too: anything else is a moved route.
    if (response.status !== 200) throw new TransportError(PROVIDER, 'Asiafly order search is unavailable', { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (cause) {
      throw new SchemaError(PROVIDER, 'Asiafly returned a reply that is not JSON', { cause });
    }
    return parseAsiafly(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAsiaflyNumber(raw);
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      // A lookup that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AsiaflyTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAsiaflyNumber(number))),
  };
};
