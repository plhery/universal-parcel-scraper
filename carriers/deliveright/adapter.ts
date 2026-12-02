import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { DELIVERIGHT_MAX_BYTES, normalizeDeliverightNumber, parseDeliverightReply, PROVIDER } from './parser.js';

/** Deliveright's tracker, over HTTPS. */
export const PAGE = 'https://app.deliveright.com/gh-lite/tracking/';
export const LOOKUP = 'https://app.deliveright.com/api/track';

/** Whether a 404 is the tracker's own JSON answer for an id it does not hold, not a missing route. */
function trackerMiss(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && reply.status === 404 && typeof reply.error === 'string';
  } catch {
    return false;
  }
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The tracking id asked for as the tracking page asks. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${LOOKUP}?order_tracking_id=${encodeURIComponent(number)}`, {
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Referer: `${PAGE}${encodeURIComponent(number)}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: DELIVERIGHT_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    // The tracker answers an id it does not hold with HTTP 404 and its JSON error; a 404 page is a moved service.
    if (response.status === 404 && trackerMiss(body)) throw new NotFoundError(PROVIDER);
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseDeliverightReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDeliverightNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'deliveright', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'deliveright', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeDeliverightNumber(number))),
  };
};
