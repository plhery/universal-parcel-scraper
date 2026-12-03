import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  COURIER_EXPRESS_MALTA_MAX_BYTES, normalizeCourierExpressMaltaNumber, type OnroLookup, parseCourierExpressMaltaReply, PROVIDER,
} from './parser.js';

/** Courier Express Malta's Onro tracker, over HTTPS; it asks the API on its own origin. */
export const PAGE = 'https://track.courierexpressmalta.com/';
export const API = 'https://track.courierexpressmalta.com/api/v1/customer/order';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required!/i;

/** The tracker's three ways to an order, in the order the adapter tries them. */
const LOOKUPS: readonly OnroLookup[] = ['code', 'trackCode', 'dropoff'];

/** The address the tracker asks for one lookup, with the language its texts come in. */
export function lookupUrl(number: string, lookup: OnroLookup): string {
  const query = new URLSearchParams({ [lookup === 'code' ? 'code' : 'trackCode']: number, language: 'en' });
  return `${API}/${lookup === 'dropoff' ? 'track-dropoffs' : 'track'}?${query.toString()}`;
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async ask(number: string, lookup: OnroLookup, signal: AbortSignal, deadline: number): Promise<CarrierResult> {
    const timeoutMs = Math.max(1, Math.floor(deadline - performance.now()));
    const { response, bytes } = await fetchBounded(lookupUrl(number, lookup), {
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: COURIER_EXPRESS_MALTA_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429] });
    const { status } = response;
    if (status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    if (status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status });
    // The API answers an unknown code with a JSON 400; a redirect, a sign-in or a missing route is a
    // moved or unavailable tracker, never a missing order.
    const json = (response.headers.get('content-type') ?? '').includes('json');
    if ((status !== 200 && status !== 400 && status !== 422) || !json) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
    }
    return parseCourierExpressMaltaReply(body, number, status, lookup);
  }

  /**
   * The order code the search box asks, then the code of a delivery link, then the code of a link to
   * one stop: a code none of them knows is not found.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    for (const lookup of LOOKUPS) {
      try {
        return await this.ask(number, lookup, signal, deadline);
      } catch (error) {
        if (!(error instanceof NotFoundError) || lookup === LOOKUPS.at(-1)) throw error;
      }
    }
    throw new NotFoundError(PROVIDER);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCourierExpressMaltaNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'courier-express-malta', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'courier-express-malta', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCourierExpressMaltaNumber(number))),
  };
};
