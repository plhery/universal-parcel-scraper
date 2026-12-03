import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CRANE_MAX_BYTES, normalizeCraneNumber, parseCraneSearch, parseCraneShipment, PROVIDER } from './parser.js';

/** Crane Worldwide's public tracker and its API, over HTTPS. */
export const PAGE = 'https://cview.craneww.com/track';
export const API = 'https://cview-api.craneww.com/api/v1/Tracking/Shipments';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async get(url: string, signal: AbortSignal, timeoutMs: number) {
    const { response, bytes } = await fetchBounded(url, {
      signal,
      headers: { Accept: 'application/json', Origin: 'https://cview.craneww.com', Referer: `${PAGE}/`, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: CRANE_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    return { status: response.status, body: decodeText(bytes, 'utf-8') };
  }

  /** The search the tracking page sends for the number, then the shipment it matched, as the page opens it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    const search = await this.get(`${API}?${new URLSearchParams({ trackingNumber: number, page: '1' })}`, signal, timeoutMs);
    // The search answers every number it takes, an unknown one with an empty list; it refuses one it cannot take with 400.
    if (search.status === 400) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the number`);
    if (search.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: search.status });
    const listing = parseCraneSearch(search.body, number);
    const shipment = await this.get(`${API}/${encodeURIComponent(listing.id)}`, signal, Math.max(1, deadline - Date.now()));
    // A shipment the search just listed and the tracker then misses is no answer about the number.
    if (shipment.status === 404) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not open the shipment it listed`);
    if (shipment.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: shipment.status });
    return parseCraneShipment(shipment.body, number, listing);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCraneNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'crane-worldwide', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'crane-worldwide', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCraneNumber(number))),
  };
};
