import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { fullHistoryQuery, normalizeRangelNumber, parseRangelShipment, PROVIDER, RANGEL_MAX_BYTES, readFullHistory, readRedirect,
  readShipment, sentToFedex } from './parser.js';

/** Rangel's tracker, over HTTPS. */
export const ORIGIN = 'https://my.rangel.com';
export const SHIPMENT = `${ORIGIN}/ShippingServices/api/shipping/GetShippingDetailShortInfo/`;
export const REDIRECT = `${ORIGIN}/UtilsService/api/localizar/`;
export const FULL_HISTORY = `${ORIGIN}/api/ExpeditionDetailService/GetExpeditionHistory`;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One of the tracking page's GET requests, with the headers its client sends without a session. */
  private async get(url: string, number: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { response, bytes } = await fetchBounded(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', Authorization: 'Bearer null', 'Cache-Control': 'no-cache', Pragma: 'no-cache',
        Referer: `${ORIGIN}/track/search/${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: RANGEL_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // Each route answers every number; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  }

  /**
   * The shipment; for a number without one, where the tracking page would send it; for a shipment whose system keeps a
   * fuller history, that history, else the shipment's own.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - Date.now()));
    const shipment = readShipment(await this.get(SHIPMENT + encodeURIComponent(number), number, signal, left()));
    if (!shipment) return readRedirect(await this.get(REDIRECT + encodeURIComponent(number), number, signal, left()), number);
    const query = fullHistoryQuery(shipment);
    let full: CarrierEvent[] | null = null;
    if (query) {
      try {
        full = readFullHistory(await this.get(`${FULL_HISTORY}?${query.toString()}`, number, signal, left()));
      } catch {
        // The shipment's own history stands when the fuller one does not answer, unless the lookup itself ended.
        signal.throwIfAborted();
      }
    }
    return parseRangelShipment(shipment, number, full);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRangelNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'rangel', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'rangel', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    // A FedEx number Rangel's tracker sends on to FedEx is not a Rangel shipment.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context).catch((error: unknown) => {
      throw sentToFedex(error) ? new NotFoundError(PROVIDER, undefined, { cause: error }) : error;
    }), () => accepted(() => normalizeRangelNumber(number))),
  };
};
