import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isLiftitOrder, LIFTIT_MAX_BYTES, normalizeLiftitNumber, parseLiftitReply, PROVIDER } from './parser.js';

/** Liftit's tracker, over HTTPS. */
export const PAGE = 'https://tracking.liftit.co/';
export const API = 'https://api.liftit.co/v1';

/** The route the tracking page asks: the order route for an order code, the task route for any other. */
export const lookupUrl = (number: string): string => (isLiftitOrder(number)
  ? `${API}/show_order/${encodeURIComponent(number)}`
  : `${API}/show_task?${new URLSearchParams({ uuid: number }).toString()}`);

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(lookupUrl(number), {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://tracking.liftit.co', Referer: PAGE,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: LIFTIT_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The task route answers an unknown code with HTTP 200 and the order route with 422; a redirect, a refusal
    // or a missing route is a moved service.
    if (response.status !== 200 && response.status !== 422) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    return parseLiftitReply(decodeText(bytes, 'utf-8'), number, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeLiftitNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'liftit', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'liftit', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeLiftitNumber(number))),
  };
};
