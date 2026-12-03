import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeSouthwestNumber, parseSouthwestShipment, PROVIDER, SOUTHWEST_MAX_BYTES } from './parser.js';

/** Southwest Airlines Cargo's tracking page and the API its script asks, over HTTPS. */
export const PAGE = 'https://www.swacargo.com/swacargo_com_ui/tracking';
export const API = 'https://cargoapi.swab2b.com/v1/shipments';

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The request the tracking page sends for the waybill: its prefix and serial run together. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(`${API}/${number}`, {
      signal,
      headers: { Accept: '*/*', Origin: 'https://www.swacargo.com', Referer: 'https://www.swacargo.com/', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: SOUTHWEST_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // A waybill the tracker does not hold is HTTP 404 with its message, which the parser reads.
    if (response.status !== 200 && response.status !== 404) {
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    }
    return parseSouthwestShipment(decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSouthwestNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'southwest-cargo', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'southwest-cargo', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSouthwestNumber(number))),
  };
};
