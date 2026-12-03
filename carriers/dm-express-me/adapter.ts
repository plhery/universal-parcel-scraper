import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { DM_EXPRESS_MAX_BYTES, normalizeDmExpressNumber, parseDmExpressReply, PROVIDER } from './parser.js';

/** DM Express's tracker, over HTTPS. */
export const PAGE = 'https://track.dmexpress.me/';
export const LOOKUP = 'https://api.dmexpress.me/api/public/track';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required!/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for as the tracking page asks: alone, as `code`. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?code=${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://track.dmexpress.me', Referer: PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: DM_EXPRESS_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429] });
    const { status } = response;
    if (status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    if (status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
    // The API answers a number it does not hold with a JSON 404 and its message; a 404 that is not
    // JSON, a redirect or a refusal is a moved or unavailable tracker, never a missing parcel.
    const json = (response.headers.get('content-type') ?? '').includes('json');
    if (status === 404 && !json) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    if (status !== 200 && status !== 404 && status !== 400 && status !== 422) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    }
    return parseDmExpressReply(body, number, status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDmExpressNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'dm-express-me', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'dm-express-me', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeDmExpressNumber(number))),
  };
};
