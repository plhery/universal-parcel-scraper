import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { MOOVA_MAX_BYTES, normalizeMoovaId, parseMoovaReply, PROVIDER } from './parser.js';

/** Moova's guest service, which the recipient's tracking page on its dashboard asks, over HTTPS. */
export const PAGE = 'https://dashboard.moova.io/external';
export const LOOKUP = 'https://api-prod.moova.io/guest/shippings/';

/**
 * The shipment's id, status, creation, type and status history: the page's own request, without the
 * recipient's contact and address, the sender and the courier it also asks for.
 */
export function lookupUrl(id: string): string {
  const query = new URLSearchParams([['includes[]', 'status_history'], ['includes[]', 'shipping_type'],
    ['fields', 'id,status,created_at,status_history,shipping_type']]);
  return `${LOOKUP}${encodeURIComponent(id)}?${query}`;
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(id: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(lookupUrl(id), {
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Origin: 'https://dashboard.moova.io', Referer: `${PAGE}?id=${id}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: MOOVA_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // An unknown id is a 404 naming it; a redirect, a refusal or another missing route is a moved service.
    if (response.status !== 200 && response.status !== 404) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    return parseMoovaReply(decodeText(bytes, 'utf-8'), id, response.status);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const id = normalizeMoovaId(raw);
    // A lookup that fails to reach the service, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'moova', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(id, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(id, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'moova', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeMoovaId(number))),
  };
};
